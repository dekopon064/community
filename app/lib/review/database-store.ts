import { ReviewFailure } from "./contracts";
import type { ReviewStore, ReviewKind, ReviewItem, ReviewCommand, ListItem, ReviewListScope, FestivalSessionNotice } from "./contracts";
import { databaseItem, databaseList } from "./database-dto";
import { mySeoulCandidateNotices, unavailableMySeoulNotices } from "./myseoul-candidate-notices";

export type RpcClient = { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };
const errors: Record<string, "conflict" | "already_processed" | "invalid_input" | "not_found" | "publish_failed" | "program_input_changed" | "program_unavailable"> = {
  program_candidate_input_changed: "program_input_changed", program_candidate_unavailable: "program_unavailable",
  classification_candidate_input_changed: "program_input_changed", classification_processing_active: "conflict",
  review_conflict: "conflict", review_already_processed: "already_processed", review_invalid_input: "invalid_input", review_not_found: "not_found", review_publish_failed: "publish_failed",
};
export class DatabaseReviewStore implements ReviewStore {
  readonly mode = "database" as const;
  private client: RpcClient;
  constructor(client: RpcClient) { this.client = client; }
  private async invoke(name: string, args: Record<string, unknown>) {
    try {
      const { data, error } = await this.client.rpc(name, args);
      if (error) throw new ReviewFailure(errors[error.message ?? ""] ?? "unavailable");
      if (data === null || data === undefined) throw new ReviewFailure("unavailable");
      return data;
    } catch (e) { if (e instanceof ReviewFailure) throw e; throw new ReviewFailure("unavailable"); }
  }
  async list(kind: ReviewKind, offset = 0, scope: ReviewListScope = "pending"): Promise<ListItem[]> {
    if (scope === "published" && kind !== "candidates") throw new ReviewFailure("invalid_input");
    const data = await this.invoke(scope === "published" ? "admin_review_published_list" : "admin_review_list", { ...(scope === "published" ? {} : { p_kind: kind }), p_offset: offset, p_limit: 25 });
    return databaseList(data);
  }
  async get(kind: ReviewKind, id: string, scope: ReviewListScope = "pending"): Promise<ReviewItem> {
    if (scope === "published" && kind !== "candidates") throw new ReviewFailure("invalid_input");
    return this.item(await this.invoke(scope === "published" ? "admin_review_published_detail" : "admin_review_detail", { ...(scope === "published" ? {} : { p_kind: kind }), p_id: id }), kind, id);
  }
  private async item(data: unknown, kind: ReviewKind, id: string): Promise<ReviewItem> {
    const item = databaseItem(data, kind, id);
    if (item.kind === "candidates" && item.status === "pending" && item.source.name === "seoul_culture_portal") {
      try {
        const rows = await this.invoke("admin_portal_candidate_session_notices", {p_id:id});
        if (!Array.isArray(rows) || !rows.every(n=>typeof n?.subject==="string" &&
          ["시작 시각","종료 시각"].includes(n.endpoint) && Array.isArray(n.evidence) &&
          n.evidence.every((e:FestivalSessionNotice['evidence'][number])=>typeof e?.source==="string" && typeof e.quote==="string" && typeof e.time==="string"))) throw new Error();
        item.festivalSessionNotices=rows.map(({subject,endpoint,evidence}:FestivalSessionNotice)=>({
          subject,endpoint,evidence:evidence.map(({source,quote,time})=>({source,quote,time}))
        }));
      } catch { item.festivalSessionNotices=null; }
    }
    if (item.kind === "candidates" && item.source.name === "myseoul_program") {
      // Source-scoped, read-only generation snapshot. A missing notice RPC must
      // not prevent reading/saving a candidate or introduce a publication gate.
      try {
        const input = await this.invoke("admin_myseoul_candidate_notice_input", { p_id: id });
        item.contentNotices = mySeoulCandidateNotices(input, id, item.programInfo!.inputFactsVersion, item.content);
      } catch { item.contentNotices = unavailableMySeoulNotices(); }
    }
    return item;
  }
  async execute(kind: ReviewKind, id: string, command: ReviewCommand, actor: string): Promise<ReviewItem> {
    if ((kind === "facts") !== ["save_facts", "exclude"].includes(command.action)) throw new ReviewFailure("invalid_input");
    const args: Record<string, unknown> = { p_id: id, p_revision: command.revision, p_version: command.version, p_actor: actor };
    const names = { save_facts: "admin_review_save_facts", exclude: "admin_review_exclude", save_candidate: "admin_review_save_candidate", review_change: "admin_myseoul_review_change", publish: "admin_review_publish", reject: "admin_review_reject", save_published_body: "admin_review_save_published_body" };
    if (command.action === "save_facts") args.p_facts = command.facts;
    let procedure: string = names[command.action];
    if (command.action === "save_candidate") {
      args.p_content = command.content;
      if (command.imageSelection) {
        procedure = "admin_review_save_candidate_image";
        args.p_image = command.imageSelection;
      }
      if ("viewing" in command) {
        procedure = "admin_review_save_candidate_viewing";
        args.p_viewing = command.viewing;
        args.p_image = command.imageSelection ?? null;
      }
    }
    if (command.action === "save_facts" && command.confirmRestored) procedure = "admin_review_save_restored";
    if (command.action === "review_change") { args.p_disposition = command.disposition; args.p_content = command.content ?? null; }
    if (command.action === "save_published_body") { args.p_public_version = command.publicVersion; args.p_body = { contentKo: command.contentKo, contentJa: command.contentJa }; }
    if ("note" in command) args.p_note = command.note;
    return this.item(await this.invoke(procedure, args), kind, id);
  }
}
