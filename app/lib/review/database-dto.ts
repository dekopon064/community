import { parseViewing } from '../programOutings';
import { filterInfo, candidateFilterInfo } from './content-filter-store';
import { sourceImageUrl } from "../sourceImages";
import { ReviewFailure } from "./contracts";
import type { ReviewItem, ReviewKind, ListItem, Facts, CandidateContent } from "./contracts";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ReviewFailure("unavailable");
  return value as Record<string, unknown>;
}
function string(value: unknown): string { if (typeof value !== "string") throw new ReviewFailure("unavailable"); return value; }
function strings(value: unknown): string[] { if (!Array.isArray(value)) throw new ReviewFailure("unavailable"); return value.map(string); }
function nullable(value: unknown) { return value === null ? null : string(value); }
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  if (!choices.includes(value as T)) throw new ReviewFailure("unavailable"); return value as T;
}
// Explicit projection is a second boundary against accidentally returning raw payloads.
export function databaseList(data: unknown): ListItem[] {
  if (!Array.isArray(data) || data.length > 25) throw new ReviewFailure("unavailable");
  return data.map((value) => { const v = object(value); return { id: string(v.id), title: string(v.title), sourceName: string(v.sourceName), status: string(v.status), reasons: strings(v.reasons) }; });
}
export function databaseItem(data: unknown, kind: ReviewKind, id: string): ReviewItem {
  const v = object(data); const src = object(v.source);
  if (v.kind !== kind || v.id !== id || !/^[0-9a-f]{64}$/.test(string(v.revision)) || !/^[0-9a-f]{64}$/.test(string(v.version)) || !Array.isArray(v.history)) throw new ReviewFailure("unavailable");
  const base = { id, revision: string(v.revision), version: string(v.version), source: { name: string(src.name), title: string(src.title), url: string(src.url), body: string(src.body) },
    history: v.history.map((entry) => { const h = object(entry); if (Number.isNaN(Date.parse(string(h.at)))) throw new ReviewFailure("unavailable"); const markers = Array.isArray(h.fields) ? h.fields : [];
      const changeLabel = markers.includes("published_body_edit") ? "공개 본문 수정" : markers.includes("source_change_review:no_impact") ? "원문 변경 확인·내용 영향 없음" : markers.includes("source_change_review:edited") ? markers.includes("source_change_stage:published") ? "공개 내용 수정·원문 변경 확인" : "후보 내용 수정·원문 변경 확인" : undefined;
      return { ...(changeLabel ? { changeLabel } : {}), action: string(h.action), actor: string(h.actor), at: string(h.at), note: string(h.note) }; }) };
  if (kind === "facts") {
    const f = object(v.facts);
    const facts: Facts = {
      productType: choice(f.productType, ["", "event_program", "policy_reference", "living_guide"]), category: choice(f.category, ["", "policy", "program", "event", "youth_space", "living"]),
      scope: choice(f.scope, ["nationwide", "specific", "unknown"]), regions: strings(f.regions), evidence: string(f.evidence), foreignEligibility: choice(f.foreignEligibility, ["eligible", "ineligible", "unknown"]),
      delivery: choice(f.delivery, ["online", "offline", "hybrid", "unknown"]), deadlineKind: choice(f.deadlineKind, ["", "fixed", "none", "closed"]), deadlineOn: string(f.deadlineOn), eventStart: string(f.eventStart), eventEnd: string(f.eventEnd),
    };
    const editableFields = strings(v.editableFields);
    if (editableFields.some((key) => !Object.hasOwn(facts, key)) || typeof v.excludeAllowed !== "boolean") throw new ReviewFailure("unavailable");
    let collectionReview;
    if (base.source.name === 'seoul_culture_portal') {
      const r=object(v.collectionReview);
      if (!Array.isArray(r.issues)||r.issues.length>100||!Array.isArray(r.matches)||r.matches.length>100||!/^[a-f0-9]{64}$/.test(string(r.observedRevision))) throw new ReviewFailure('unavailable');
      let festival;
      if (r.festival != null && r.observedRevision === base.revision) {
        const evidence = object(r.festival);
        if (!Array.isArray(evidence.fields) || typeof evidence.facilityOnly !== 'boolean' ||
            typeof evidence.periodConflict !== 'boolean') throw new ReviewFailure('unavailable');
        festival = {revision:base.revision, category:string(evidence.category), facilityOnly:evidence.facilityOnly,
          periodConflict:evidence.periodConflict, fields:evidence.fields.map(entry => {
            const f=object(entry);
            return {field:choice(f.field,['venue','period','hours','audience','fee'] as const),value:string(f.value)};
          })};
      }
      collectionReview={...(Array.isArray(r.officialLinks)?{officialLinks:strings(r.officialLinks)}:{}),...(festival?{festival}:{}),outcome:choice(r.outcome,['new_review','change_review','duplicate_skipped','scope_excluded']),observedRevision:string(r.observedRevision),
        issues:r.issues.map(value=>{const i=object(value);return{code:string(i.code),field:string(i.field),evidence:strings(i.evidence)};}),
        matches:r.matches.map(value=>{const m=object(value);if(!/^[a-f0-9-]{36}$/.test(string(m.id)))throw new ReviewFailure('unavailable');return{id:string(m.id),title:string(m.title),source:string(m.source),kind:choice(m.kind,['same_official_identity','possible_overlap'])};})};
    }
    return { ...base, kind, facts, ...(collectionReview?{collectionReview}:{}), filterInfo: filterInfo(v.filterInfo, base.revision), editableFields: editableFields as (keyof Facts)[], excludeAllowed: v.excludeAllowed,
      restoredReviewPending: v.restoredReviewPending === true,
      status: choice(v.status, ["open", "resolved", "excluded"]), reasons: strings(v.reasons), aiStatus: choice(v.aiStatus, ["blocked", "queued", "claimed", "completed", "failed", "cancelled"]) };
  }
  const c = object(v.content); const content = Object.fromEntries(["titleKo", "titleJa", "summaryKo", "summaryJa", "contentKo", "contentJa"].map((key) => [key, string(c[key])])) as CandidateContent;
  const publishedAt = nullable(v.publishedAt);
  if (publishedAt !== null && Number.isNaN(Date.parse(publishedAt))) throw new ReviewFailure("unavailable");
  if (v.publishedBodyVersion !== undefined && (v.status !== "published" || !/^[a-f0-9]{64}$/.test(string(v.publishedBodyVersion)))) throw new ReviewFailure("unavailable");
  let programInfo;
  let image;
  if (v.image !== undefined) {
    const i = object(v.image);
    const mode = choice(i.mode, ["source", "override", "none"] as const);
    const url = nullable(i.url), sourceUrl = nullable(i.sourceUrl);
    if ((mode === "override" ? !sourceImageUrl(url) || sourceImageUrl(url) !== url : url !== null) ||
        (sourceUrl !== null && sourceImageUrl(sourceUrl) !== sourceUrl)) throw new ReviewFailure("unavailable");
    image = { mode, url, sourceUrl };
  }
  if (["seoul_reservation", "myseoul_program"].includes(base.source.name)) {
    const p = object(v.programInfo);
    if (!Number.isSafeInteger(p.inputFactsVersion) || Number(p.inputFactsVersion) < 1 || !Number.isSafeInteger(p.currentFactsVersion) || Number(p.currentFactsVersion) < 1 ||
        typeof p.inputChanged !== "boolean" || typeof p.canPublish !== "boolean" || (base.source.name !== "myseoul_program" && (p.inputChanged !== (p.inputFactsVersion !== p.currentFactsVersion) || (p.inputChanged && p.canPublish))) || (base.source.name === "myseoul_program" && p.inputChanged && p.canPublish && p.changeReviewed !== true)) throw new ReviewFailure("unavailable");
    programInfo = { inputFactsVersion: Number(p.inputFactsVersion), currentFactsVersion: Number(p.currentFactsVersion), inputChanged: p.inputChanged, canPublish: p.canPublish,
      applicationPeriod: string(p.applicationPeriod), operatingPeriod: string(p.operatingPeriod), ...(base.source.name === "myseoul_program" ? { changeReviewed: p.changeReviewed === true, changedFields: p.changedFields === undefined ? [] : strings(p.changedFields), comparisonAvailable: p.comparisonAvailable === true } : {}) };
  }
  return { ...base, kind, content, ...(v.viewing ? {viewing:parseViewing(v.viewing)} : {}), filterInfo: candidateFilterInfo(v.filterInfo), status: choice(v.status, ["pending", "published", "rejected", "superseded"]), category: choice(v.category, ["", "policy", "program", "event", "youth_space", "living"]), period: string(v.period), publishedAt, publishedId: nullable(v.publishedId), ...(base.source.name === "myseoul_program" ? { publishedSlug: nullable(v.publishedSlug ?? null) } : {}), ...(programInfo ? { programInfo } : {}), ...(image ? { image } : {}), ...(v.publishedBodyVersion !== undefined ? { publishedBodyVersion: string(v.publishedBodyVersion) } : {}) };
}
