"use client";

import ProgramViewingEditor from './ProgramViewingEditor';
import { sameViewing, type Viewing } from '../../lib/programOutings';
import {CandidateQuality} from "./ReviewAssistance";
import { CandidateSource, CandidateRegistration, CandidateFilterAlert, RegistrationLink } from './CandidateReviewContext';
import { candidateSourceName } from '@/app/lib/review/candidate-display';
import FilterReviewPanel from './FilterReviewPanel';
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { CandidateImageSelection, CandidateContent, Facts, ReviewItem, ReviewKind, ListItem, ReviewCommand } from "@/app/lib/review/contracts";
import { aiStatusText, categories, failureText, homeColorNotice, reasonText, sourceLink, statusText } from "@/app/lib/review/presentation";
import { CandidateEditor, FactsEditor, fieldClass, primaryButton, secondaryButton } from "./ReviewEditors";
import { CandidateContentNotices } from "./CandidateContentNotices";
import { workerSources } from '@/app/lib/pc-worker/contracts';
import { SeoulCandidateCorrection } from "./SeoulAiCorrection";
import CandidateImageEditor, { candidateImageError } from "./CandidateImageEditor";
import { canEditCandidateImage } from "@/app/lib/review/candidate-images";
import ProgramReviewPanel from "./ProgramReviewPanel";
import LocationResearchPanel from "./LocationResearchPanel";
import MySeoulReviewPanel from "./MySeoulReviewPanel";
import { myseoulGuidance } from "@/app/lib/review/myseoul-contract";
import AiQueuePanel from "./AiQueuePanel";
import CandidateBatchList from './CandidateBatchList';
import PcWorkerPanel,{PcWorkerProvider,PcAiRunPanel,QualityRetryControl} from './PcWorkerPanel';
import type {AiReview} from '@/app/lib/review/ai-review';
import type {SuitabilityRow} from '@/app/lib/review/suitability';
import TrashPanel from "./TrashPanel";
import { quickReasons } from "@/app/lib/review/trash";
import type { QuickReason } from "@/app/lib/review/trash";
import ClassificationPanel from "./ClassificationPanel";
import FactsGuidance from "./FactsGuidance";
import { programReasonText } from "@/app/lib/review/program-contract";
import { canEditPublishedBody, publishedBodyCommand } from "@/app/lib/review/published-body";
import { reviewDetailPath } from "@/app/lib/review/program-ui";
import PublishedHomeColor from './PublishedHomeColor';
import PublishedHomeFeatured from './PublishedHomeFeatured';
import { PortalSourceLinks } from './CulturePortalReview';

class RequestFailure extends Error {
  code: string; fields: Record<string, string>;
  constructor(code: string, fields: Record<string, string> = {}) { super(code); this.code = code; this.fields = fields; }
}
async function call(path: string, body?: unknown, signal?: AbortSignal) {
  const response = await fetch(path, { cache: "no-store", credentials: "same-origin", signal, ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new RequestFailure(data?.code ?? "unavailable", data?.fields);
  if (!["local-fixture", "database"].includes(data?.mode)) throw new RequestFailure("unavailable");
  return data;
}
function candidateResultStatus(action: "save_candidate" | "publish" | "reject") {
  return action === "publish" ? "published" : action === "reject" ? "rejected" : "pending";
}
function time(value: string) { return new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "short" }).format(new Date(value)); }
function focusTask(element: HTMLElement | null) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: "start" });
}

export default function ReviewWorkspace() {
  const [kind, setKind] = useState<ReviewKind | "ai" | "trash" | "published">("facts");
  const [list, setList] = useState<ListItem[]>([]);
  const [item, setItem] = useState<ReviewItem | null>(null);
  const [programId, setProgramId] = useState<string | null>(null);
  const [myseoulId, setMyseoulId] = useState<string | null>(null);
  const [programBlocked, setProgramBlocked] = useState(false);
  const [locationBusy, setLocationBusy] = useState(false);
  const [colorBlocked,setColorBlocked] = useState(false);
  const [featuredBlocked,setFeaturedBlocked] = useState(false);
  const [aiBlocked,setAiBlocked]=useState(false);
  const [facts, setFacts] = useState<Facts | null>(null);
  const [imageSelection, setImageSelection] = useState<CandidateImageSelection | null>(null);
  const [viewing,setViewing] = useState<Viewing | null>(null);
  const [content, setContent] = useState<CandidateContent | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterBlocked, setFilterBlocked] = useState(false);
  const [operationBusy, setBusy] = useState(false);
  const [festivalSaveTarget,setFestivalSaveTarget]=useState<string|null>(null);
  const [classificationBlocked,setClassificationBlocked]=useState(false),[classificationActive,setClassificationActive]=useState(false);
  const busy = operationBusy || filterBlocked || classificationBlocked || aiBlocked || locationBusy || colorBlocked || featuredBlocked;
  const [error, setError] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState("");
  const programResult = useCallback((next: { id: string; status: string; aiStatus?: string; source: { title: string; name?: string }; result: { reasons: string[] } }) => {
    if (next.status==='resolved' || next.status==='excluded') { setFactsTotal(null);setReload(n=>n+1); }
    if (next.status==='resolved' && next.aiStatus==='queued') setNotice(`${next.source.title} · AI 작업 대기에 등록됐습니다.`);
    setList(old => old.flatMap(entry => entry.id === next.id && ["resolved", "excluded"].includes(next.status) ? [] : [entry.id === next.id ? { ...entry, title: next.source.title, status: next.status, reasons: next.status === "open" ? next.result.reasons : [] } : entry]));
    if (next.status === "excluded") { setProgramId(null); setMyseoulId(null); setNotice("제외했습니다. 제외 시각부터 72시간 이내에 휴지통에서 복구할 수 있습니다."); }
  }, []);
  const [note, setNote] = useState("");
  const [changeNote, setChangeNote] = useState("");
  const [confirmation, setConfirmation] = useState<"publish" | "reject" | "exclude" | "save_published_body" | null>(null);
  const [reload, setReload] = useState(0);
  const [mode, setMode] = useState<"database" | "local-fixture" | null>(null);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [factsTotal,setFactsTotal] = useState<number|null>(null);
  const [aiMoved,setAiMoved] = useState<string[]>([]);
  const [candidateTotal, setCandidateTotal] = useState<number | null>(null);
  const [nextIndex, setNextIndex] = useState<number | null>(null);
  const listGeneration = useRef(0);
  const silentSave = useRef(false);
  const requestedQuality = useRef<string|null>(null);
  const completedAction = useRef<string | null>(null);
  type CandidateAction = Extract<ReviewCommand, { action: "save_candidate" | "publish" | "reject" }>;
  const uncertainAction = useRef<CandidateAction | null>(null);
  const pendingRequest = useRef<{ key: string; id: string } | null>(null);
  const sending = useRef(false);
  const trashBusy = useCallback((value: boolean) => setBusy(value), []);
  const restored = useCallback(() => setReload(n => n + 1), []);
  const workspace = useRef<HTMLDivElement>(null);
  const requestedFact = useRef<string | null>(null);
  const factOpened = useCallback((id: string, heading: HTMLElement | null) => {
    if (requestedFact.current !== id || !heading) return;
    requestedFact.current = null;
    workspace.current?.querySelectorAll<HTMLDetailsElement>('details[data-review-result][open]').forEach(panel => { panel.open = false; });
    focusTask(heading);
  }, []);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const resultMessage = useRef<HTMLParagraphElement>(null);
  const errorMessageBox = useRef<HTMLDivElement>(null);
  const confirmationBox = useRef<HTMLElement>(null);
  const imageEditable = canEditCandidateImage(item);
  const imageDirty = Boolean(imageEditable && imageSelection && item?.kind === "candidates" && (item.image?.mode !== imageSelection.mode || item.image?.url !== imageSelection.url));
  const invalidImage = imageEditable && imageSelection ? candidateImageError(imageSelection) : "";
  const contentDirty = Boolean(item && (item.kind === "facts" ? JSON.stringify(item.facts) !== JSON.stringify(facts) : JSON.stringify(item.content) !== JSON.stringify(content)));
  const viewingEditable = kind === 'candidates' && item?.kind === 'candidates' && item.category === 'program' && item.status === 'pending';
  const viewingDirty = viewingEditable && !sameViewing(viewing,item.viewing);
  const fieldsDirty = contentDirty || imageDirty || viewingDirty;
  const dirty = programBlocked || fieldsDirty || Boolean(note) || Boolean(changeNote);
  const publishedMode = kind === "published";
  const detailKind = publishedMode ? "candidates" : kind;
  const publishedEditable = publishedMode && canEditPublishedBody(item);
  const detailQuery = publishedMode ? "?status=published" : "";
  const publicChange = Boolean(item?.kind === "candidates" && item.source.name === "myseoul_program" && item.status === "published" && item.programInfo?.inputChanged && !publishedMode);
  const festivalForm=item?.kind==="facts"&&Boolean(item.collectionReview?.festival);
  const processed = item && (item.kind === "facts" ? item.status !== "open" : item.status !== "pending" && !publicChange && !publishedEditable);
  const locked = busy || Boolean(processed) || Boolean(confirmation);

  useEffect(() => {
    if (kind === "ai" || kind === "trash") return;
    const controller = new AbortController();
    const generation = ++listGeneration.current;
    const current = () => !controller.signal.aborted && generation === listGeneration.current;
    const scope = kind === "published" ? "&status=published" : "&includeTotal=1";
    call(`/api/admin/review?kind=${kind === "published" ? "candidates" : kind}&offset=${offset}${scope}`, undefined, controller.signal).then((data) => {
      if (!current()) return;
      if (kind !== "published") {
        if (!Number.isSafeInteger(data.total) || data.total < 0 || !Number.isSafeInteger(data.offset)) throw new RequestFailure("unavailable");
        if(kind==='facts') setFactsTotal(data.total);
        else setCandidateTotal(data.total);
        setOffset(data.offset);
      }
      setList(data.items); setMode(data.mode); setHasMore(data.hasMore); setError(""); setLoading(false);
    }).catch((e) => { if (current()) { setError(e instanceof RequestFailure ? e.code : "unavailable"); setLoading(false); } });
    return () => controller.abort();
  }, [kind, reload, offset]);

  function suitabilityMoved(rows:SuitabilityRow[]) {
    const movedAi = rows.filter(row=>row.queue==='ai').map(row=>row.id);
    if(movedAi.length) setAiMoved(movedAi);
    if(kind!=='facts') return;
    const movedFacts = new Set(rows.filter(row=>row.queue==='facts').map(row=>row.id));
    if(!movedFacts.size) return;
    ++listGeneration.current;
    setList(old=>old.filter(entry=>!movedFacts.has(entry.id)));
    setFactsTotal(null);
    setReload(n=>n+1);
    const selectedId = programId ?? myseoulId ?? item?.id;
    if(selectedId && movedFacts.has(selectedId)) {
      setProgramId(null);setMyseoulId(null);setItem(null);setFacts(null);
      setNote('');setChangeNote('');setConfirmation(null);setErrors({});
      setNotice('선택한 항목을 휴지통으로 이동했습니다.');
    }
  }

  // Move focus with the task, especially when the mobile detail is below the list.
  useEffect(() => { if (item?.kind === "facts") factOpened(item.id, detailHeading.current);
    else if (item && !silentSave.current) {
      const quality = requestedQuality.current===item.id ? workspace.current?.querySelector<HTMLElement>('section[aria-label="후보 품질 검수"]') : null;
      requestedQuality.current=null;
      focusTask(quality??detailHeading.current);
    }
  }, [item, factOpened]);
  useEffect(() => { if (error) focusTask(errorMessageBox.current); else if (notice && !silentSave.current) focusTask(resultMessage.current); }, [error, notice]);
  useEffect(() => { if (confirmation) focusTask(confirmationBox.current); }, [confirmation]);

  function accept(next: ReviewItem) {
    setViewing(next.kind === 'candidates' ? next.viewing ?? null : null);
    setItem(next); setFacts(next.kind === "facts" ? next.facts : null); setContent(next.kind === "candidates" ? next.content : null);
    setImageSelection(next.kind === "candidates" && next.image ? { mode: next.image.mode, url: next.image.url } : null);
    setNote(""); setChangeNote(""); setConfirmation(null); setErrors({});
  }
  async function select(id: string, source?: string, focusQuality=false) {
    if (busy || dirty || confirmation || kind === "ai" || kind === "trash") return;
    const sourceName = source ?? list.find(row => row.id === id)?.sourceName;
    requestedFact.current = kind === "facts" ? id : null;
    if (kind === "facts" && (myseoulId === id || programId === id)) {
      const heading = workspace.current?.querySelector<HTMLElement>('[data-fact-heading]');
      if (heading) { factOpened(id, heading); return; }
    }
    silentSave.current = false; completedAction.current = null; uncertainAction.current = null; setNextIndex(null);
    setError(""); setNotice(""); setItem(null);
    if (kind === "facts" && sourceName === "myseoul_program") { setProgramId(null); setMyseoulId(id); return; }
    setMyseoulId(null);
    if (kind === "facts" && sourceName === "seoul_reservation") { setProgramId(id); return; }
    setProgramId(null); setBusy(true);
    try {
      const data = await call(reviewDetailPath(detailKind, id, sourceName ?? "") + detailQuery);
      if (source && (data.item?.id !== id || data.item?.source?.name !== source)) throw new RequestFailure("unavailable");
      requestedQuality.current=focusQuality?id:null;
      accept(data.item);

    }
    catch (e) { setError(e instanceof RequestFailure ? e.code : "unavailable"); }
    finally { setBusy(false); }
  }
  function switchKind(next: ReviewKind | "ai" | "trash" | "published") {
    if (busy || dirty || confirmation || next === kind) return;
    requestedFact.current = null;
    ++listGeneration.current; setNextIndex(null); setCandidateTotal(null); silentSave.current = false;
    setKind(next); setOffset(0); setList([]); setItem(null); setProgramId(null); setMyseoulId(null); setFacts(null); setContent(null); setNotice(""); setError(""); setErrors({}); setLoading(next !== "ai" && next !== "trash");
  }
  async function openBatchCandidate(id:string){
    if(busy||dirty||confirmation)return;
    switchKind('candidates');setBusy(true);
    try{const data=await call('/api/admin/review/candidates/'+id);accept(data.item);}
    catch{setError('unavailable');}finally{setBusy(false);}
  }
  function openAiRecheck(next:AiReview){
    if(busy||dirty||confirmation||!next.recheckPending)return;
    openFailedFacts(next.sourceItemId,next.sourceName,'AI 대기는 보류 중입니다. 필요한 사실을 수정한 뒤 AI 작업 대기에서 최신 값을 확인하고 재검토를 완료해 주세요.');
  }
  function openFailedFacts(id:string,source:string,notice=''){
    if(busy||dirty||confirmation)return;
    requestedFact.current=id;
    setKind('facts');setOffset(0);setItem(null);setFacts(null);setContent(null);setNotice(notice);setError('');setLoading(true);setReload(n=>n+1);
    if(source==='seoul_reservation'){setProgramId(id);setMyseoulId(null);}
    else if(source==='myseoul_program'){setMyseoulId(id);setProgramId(null);}
    else{setProgramId(null);setMyseoulId(null);setBusy(true);void call(`/api/admin/review/facts/${id}`).then(data=>accept(data.item)).catch(e=>setError(e instanceof RequestFailure?e.code:'unavailable')).finally(()=>setBusy(false));}
  }
  function applyCandidate(command: CandidateAction, next: Extract<ReviewItem, { kind: "candidates" }>, result: string) {
    ++listGeneration.current;
    completedAction.current = command.action !== "save_candidate" || next.version !== command.version ? next.id + ":" + command.version : null;
    uncertainAction.current = null;
    silentSave.current = command.action === "save_candidate";
    setError(""); accept(next);
    if (command.action === "save_candidate") {
      setList(old => old.map(entry => entry.id === next.id ? { ...entry, title: next.content.titleKo, status: next.status } : entry));
    } else {
      setNextIndex(Math.max(0, list.findIndex(entry => entry.id === next.id)));
      setList(old => old.filter(entry => entry.id !== next.id));
      setItem(null); setContent(null); setImageSelection(null);
      setCandidateTotal(null);
      setReload(n => n + 1);
    }
    setNotice(result);
  }
  async function checkCandidateResult(command: CandidateAction) {
    if (!item || item.kind !== "candidates") return;
    if (command.action === "save_candidate" && (JSON.stringify(content) !== JSON.stringify(command.content) ||
        ("viewing" in command && !sameViewing(viewing,command.viewing)) ||
        (command.imageSelection && (imageSelection?.mode !== command.imageSelection.mode || imageSelection?.url !== command.imageSelection.url)))) return false;
    if (command.action !== "save_candidate" && (fieldsDirty || (command.action === "reject" && note !== command.note))) return false;
    const data = await call(`/api/admin/review/candidates/${item.id}`);
    const next: ReviewItem = data.item;
    if (next?.id !== item.id || next.kind !== "candidates" || next.version === command.version ||
        next.revision !== command.revision || next.status !== candidateResultStatus(command.action)) return false;
    if (command.action === "save_candidate") {
      if (Object.entries(command.content).some(([key, value]) => next.content[key as keyof CandidateContent] !== value.trim())) return false;
      if ('viewing' in command && !sameViewing(next.viewing,command.viewing)) return false;
      const image = command.imageSelection;
      if (image && (next.image?.mode !== image.mode || next.image?.url !== image.url)) return false;
    }
    const status = command.action === "save_candidate" ? "비공개 저장본 일치" : statusText[next.status];
    applyCandidate(command, next, `${next.content.titleKo} · 최신 조회로 확인한 결과: ${status}`);
    return true;
  }
  async function submit(command: ReviewCommand & { reasonCode?: QuickReason }) {
    if (!item || busy || sending.current) return;
    const candidateCommand = kind === "candidates" && (command.action === "save_candidate" || command.action === "publish" || command.action === "reject") ? command : null;
    if (candidateCommand && completedAction.current === item.id + ":" + command.version) return;
    silentSave.current = false;
    sending.current = true;
    setBusy(true); setError(""); setErrors({}); setNotice("");
    try {
      const payload = command.action === "exclude" ? { action: "exclude", id: item.id, revision: command.revision, version: command.version, reasonCode: command.reasonCode ?? "custom", note: command.note } : null;
      const key = JSON.stringify(payload);
      if (payload && pendingRequest.current?.key !== key) pendingRequest.current = { key, id: crypto.randomUUID() };
      const data = await call(payload ? "/api/admin/review-trash" : `/api/admin/review/${detailKind}/${item.id}${detailQuery}`, payload ? { ...payload, requestId: pendingRequest.current!.id } : command);
      const next: ReviewItem = data.item;
      if (candidateCommand) {
        if (next?.id !== item.id || next.kind !== "candidates" || next.status !== candidateResultStatus(candidateCommand.action) || !next.content || !next.version) throw new RequestFailure("unavailable");
        const result = candidateCommand.action === "save_candidate" ? "비공개로 저장했습니다." :
          candidateCommand.action === "reject" ? "반려했습니다." : `승인·게시와 이력을 기록했습니다. ${data.mode === "database" ? homeColorNotice(data.homeColor) : "로컬 시험에서는 실제 이미지 분석을 실행하지 않았습니다."}`;
        applyCandidate(candidateCommand, next, `${next.content.titleKo} · ${result}${data.mode === "local-fixture" ? " 실제 DB 저장·게시는 아닌 로컬 시험 결과입니다." : ""}`);
        return;
      }
      accept(next); setChangeNote("");
      if (next.kind==='facts' && (next.status==='resolved' || next.status==='excluded')) { setFactsTotal(null);setReload(n=>n+1); }
      setList((old) => old.flatMap((entry) => next.kind === "facts" && entry.id === next.id && ["resolved", "excluded"].includes(next.status) ? [] : [entry.id === next.id ? { ...entry, status: next.status, title: next.kind === "candidates" ? next.content.titleKo : next.source.title, reasons: next.kind === "facts" ? next.reasons : [] } : entry]));
      const result = command.action === "save_facts" && next.kind === "facts" ?
        next.status === "excluded" ? "사실 저장 후 대상 부적격으로 판정되었습니다. AI는 진행하지 않습니다." : `사실을 저장했습니다. 남은 확인 사유 ${next.reasons.length}개. ${aiStatusText[next.aiStatus]} 저장 요청에서 AI를 실행하지 않았습니다.` :
        command.action === "review_change" ? `${publicChange && command.disposition === "edited" ? "공개 내용을 수정하고 " : ""}최신 원문 대조와 처리 근거를 저장했습니다. AI 실행·재번역은 하지 않았습니다.` :
        command.action === "save_published_body" ? "한국어·일본어 공개 본문과 수정 이력을 저장했습니다. 게시 시각과 탐색 정보는 유지했습니다." :
        command.action === "save_candidate" ? "수정 내용을 비공개로 저장했습니다. AI 실행·재번역은 하지 않았습니다." :
        command.action === "publish" ? `저장된 내용의 승인·게시와 이력을 기록했습니다. ${data.mode === "local-fixture" ? "로컬 시험에서는 실제 이미지 분석을 실행하지 않았습니다." : homeColorNotice(data.homeColor)}` : command.action === "exclude" ? `제외했습니다. ${time(data.expiresAt)} (한국 시간)까지 휴지통에서 복구할 수 있습니다.` : "사유를 기록하고 후보를 반려했습니다.";
      if (command.action === "exclude") { setItem(null); setFacts(null); pendingRequest.current = null; }
      setNotice(data.mode === "local-fixture" ? `${result} 실제 DB 저장·게시는 아닌 로컬 시험 결과입니다.` : result);
    } catch (e) {
      const code = e instanceof RequestFailure ? e.code : "unavailable";
      setConfirmation(null);
      if (candidateCommand && code === "unavailable") {
        uncertainAction.current = candidateCommand;
        if (await checkCandidateResult(candidateCommand).catch(() => false)) return;
        setError("candidate_result_unknown");
      } else {
        setError(code); setErrors(e instanceof RequestFailure ? e.fields : {});
      }
    } finally { sending.current = false; setBusy(false); }
  }
  function confirmAction() {
    if (!item || !confirmation) return;
    if (confirmation === "save_published_body") {
      if (content && canEditPublishedBody(item)) void submit(publishedBodyCommand(item, content.contentKo, content.contentJa, note));
    } else if (confirmation === "publish") void submit({ ...preconditions(), action: "publish" });
    else void submit({ ...preconditions(), action: confirmation, note });
  }
  function preconditions() { return { revision: item!.revision, version: item!.version }; }
  const errorMessage = error === "candidate_result_unknown" ? "최신 조회로 처리 결과를 확인하지 못했습니다. 입력은 유지했습니다." : error ? publishedMode && error === "program_unavailable" ? "현재 수집원 권한 또는 공개 상태로 본문을 수정할 수 없습니다. 입력은 유지했습니다." : failureText[error] ?? failureText.unavailable : "";
  const source = item ? sourceLink(item.source.url) : null;

  const ordinaryList=<>
        {!list.length && !error && (kind !== "candidates" || candidateTotal === 0) && <p className="py-6 leading-7 text-info-muted">현재 검토할 항목이 없습니다. 새 항목이 준비되면 이 목록에서 확인할 수 있습니다.</p>}
        <ul className="divide-y divide-info-rule border-y border-info-rule">
          {list.map((entry) => <li key={entry.id}><button disabled={busy || (kind === "candidates" && candidateTotal === null) || dirty || Boolean(confirmation)} aria-current={(item?.id ?? myseoulId ?? programId) === entry.id ? "true" : undefined} className={`w-full px-3 py-5 text-left hover:bg-info-surface disabled:cursor-not-allowed disabled:opacity-60 ${(item?.id ?? myseoulId ?? programId) === entry.id ? "bg-info-surface" : ""}`} onClick={() => select(entry.id)}>
            <span className="block text-sm text-info-status">{statusText[entry.status] ?? "상태 확인 필요"}</span>
            <span className="mt-2 block break-keep font-semibold leading-6">{entry.title}</span>
            <span className="mt-2 block text-sm text-info-muted">{entry.sourceName === "myseoul_program" ? "마이서울플러스" : entry.sourceName === "seoul_reservation" ? "서울 공공서비스예약" : entry.sourceName === "seoul_culture_portal" ? "서울문화포털" : entry.sourceName}</span>
            {entry.reasons.length > 0 && <span className="mt-2 block text-sm leading-6 text-info-body">{entry.sourceName === "myseoul_program" ? myseoulGuidance(entry.reasons[0]) : entry.sourceName === "seoul_reservation" ? programReasonText[entry.reasons[0]] ?? "원문에서 추가 사실을 확인해 주세요." : reasonText(entry.reasons[0]).title}{entry.reasons.length > 1 ? ` 외 ${entry.reasons.length - 1}개` : ""}</span>}
          </button></li>)}
        </ul>
        <div className="mt-4 flex flex-wrap gap-2">
          <button className={secondaryButton} disabled={busy || (kind === "candidates" && candidateTotal === null) || dirty || Boolean(confirmation) || offset === 0} onClick={() => { setOffset((n) => Math.max(0, n - 25)); setItem(null); setProgramId(null); setMyseoulId(null); setLoading(true); }}>이전 목록</button>
          <button className={secondaryButton} disabled={busy || (kind === "candidates" && candidateTotal === null) || dirty || Boolean(confirmation) || !hasMore} onClick={() => { setOffset((n) => n + 25); setItem(null); setProgramId(null); setMyseoulId(null); setLoading(true); }}>다음 목록</button>
        </div>
  </>;
  return <PcWorkerProvider><div ref={workspace} className="mt-8">
    <PcWorkerPanel showFactAdvice={kind==='facts'} reviewRevision={reload} disabled={busy || dirty || Boolean(confirmation)} onSuitabilityMoved={suitabilityMoved} />
    <nav aria-label="검토 단계" className="flex flex-wrap gap-2 border-b border-info-rule pb-4">
      <Link href="/ko/admin/living" className={secondaryButton} aria-disabled={busy||dirty||Boolean(confirmation)} onClick={event=>{if(busy||dirty||confirmation)event.preventDefault();}}>생활 글 작성</Link>
      <button type="button" aria-current={kind === "facts" ? "page" : undefined} disabled={busy || dirty || Boolean(confirmation)} onClick={() => switchKind("facts")} className={kind === "facts" ? primaryButton : secondaryButton}>사람 사실 review</button>
      <button type="button" aria-current={kind === "ai" ? "page" : undefined} disabled={busy || dirty || Boolean(confirmation)} onClick={() => switchKind("ai")} className={kind === "ai" ? primaryButton : secondaryButton}>AI 작업 대기</button>
      <button type="button" aria-current={kind === "candidates" ? "page" : undefined} disabled={busy || dirty || Boolean(confirmation)} onClick={() => switchKind("candidates")} className={kind === "candidates" ? primaryButton : secondaryButton}>AI 결과 후보 검토</button>
      <button type="button" aria-current={publishedMode ? "page" : undefined} disabled={busy || dirty || Boolean(confirmation)} onClick={() => switchKind("published")} className={publishedMode ? primaryButton : secondaryButton}>게시된 글</button>
      <button type="button" aria-current={kind === "trash" ? "page" : undefined} disabled={busy || dirty || Boolean(confirmation)} onClick={() => switchKind("trash")} className={kind === "trash" ? primaryButton : secondaryButton}>휴지통</button>
    </nav>
    <TrashPanel active={kind === "trash"} onBusy={trashBusy} onRestored={restored} />
    <AiQueuePanel onChanged={restored} active={kind === "ai"} movedSourceIds={aiMoved} onBusy={setAiBlocked} onReview={openAiRecheck} execution={kind==="ai"&&<PcAiRunPanel onFacts={openFailedFacts} disabled={busy || dirty || Boolean(confirmation)} onReviewCandidates={()=>switchKind("candidates")} onOpenCandidate={openBatchCandidate}/>}/>
    <div hidden={kind === "ai" || kind === "trash"}>
    <p className="my-5 max-w-3xl leading-7 text-info-body">{kind === "facts" ? "원문에서 사실을 확인하고 부족한 판단을 입력하세요. 사실 검토를 통과하면 AI 대기 여부를 확인할 수 있습니다." : publishedMode ? "게시된 글의 한국어·일본어 상세 본문을 수정합니다. ‘공개 본문 저장’은 현재 공개 글에 직접 반영되며, 수정 사유와 전후 이력을 남깁니다." : publicChange ? "공개된 콘텐츠의 원문 변경을 확인합니다. ‘공개 내용 수정·변경 확인’은 현재 공개 글에 직접 반영됩니다." : "AI가 작성한 두 언어의 내용을 확인하세요. 수정 저장은 비공개이며, 최종 공개는 ‘승인하고 게시’로 처리합니다."}</p>
    {loading ? <p className="border-y border-info-rule py-8 text-info-muted" role="status">검토 목록을 불러오는 중입니다.</p> : mode === "local-fixture" && (!error || list.length > 0) ? <p className="mb-6 border-y border-info-rule py-3 text-sm leading-6 text-info-status">로컬 시험 데이터 · 실제 저장·게시 아님 · 서버 재시작 시 시험 내용이 초기화됩니다.</p> : null}
    {error && <div ref={errorMessageBox} tabIndex={-1} role="alert" className="my-5 scroll-mt-36 border-y border-info-rule py-5">
      <p className="max-w-3xl leading-7 text-info-status">{errorMessage}</p>
      {error === "not_connected" && <p className="mt-3 max-w-3xl text-info-body">권한 확인은 완료됐습니다. 연결 전에는 아래 두 검토 단계의 실제 데이터가 표시되지 않습니다.</p>}
      <div className="mt-4 flex flex-wrap gap-4">
        {["signed_out", "forbidden"].includes(error) && <Link prefetch={false} className={secondaryButton} href="/ko/login?next=%2Fko%2Fadmin">로그인 상태 확인</Link>}
        {error === "candidate_result_unknown" && <button className={secondaryButton} disabled={busy} onClick={async () => {
          const command = uncertainAction.current;
          if (sending.current || !command) return;
          sending.current = true; setBusy(true);
          try { await checkCandidateResult(command); } catch { /* Keep the draft and the read-only retry. */ }
          finally { sending.current = false; setBusy(false); }
        }}>처리 결과 다시 확인</button>}
        {!item && <button className={secondaryButton} disabled={busy || loading || dirty} onClick={() => { setLoading(true); setError(""); setReload((n) => n + 1); }}>목록 다시 확인</button>}
        {item && <button className={secondaryButton} disabled={busy} onClick={async () => { setBusy(true); try { const data = await call(`/api/admin/review/${detailKind}/${item.id}${detailQuery}`); accept(data.item); setError(""); setNotice(""); } catch (e) { setError(e instanceof RequestFailure ? e.code : "unavailable"); } finally { setBusy(false); } }}>입력을 버리고 최신 내용 불러오기</button>}
      </div>
    </div>}
    {notice && <p ref={resultMessage} tabIndex={-1} role="status" className="my-5 scroll-mt-36 border-y border-info-rule py-4 leading-7 text-info-body">{notice}</p>}
    {kind==='facts'&&<LocationResearchPanel refreshKey={String(reload)+'/'+String(factsTotal)} disabled={loading||operationBusy||filterBlocked||classificationBlocked||aiBlocked||dirty||Boolean(confirmation)} onOpenReview={select} onBusy={setLocationBusy} onSaved={()=>{setProgramId(null);setMyseoulId(null);setItem(null);setReload(n=>n+1);}}/>}
    {!loading && <div className="grid gap-8 lg:grid-cols-[17rem_minmax(0,1fr)]">
      <aside aria-label="검토 목록" className="min-w-0">
        <h2 className="mb-3 text-lg font-bold">{kind === "facts" ? "사실 확인 항목" : publishedMode ? "게시된 글" : "결과 후보"}
          {kind === "facts" && <span className="ml-2 text-sm font-normal">{factsTotal===null ? (error ? "남은 건수 확인 필요" : "남은 건수 확인 중") : `남은 ${factsTotal}건`}</span>}
          {kind === "candidates" && <span className="ml-2 text-sm font-normal">{candidateTotal === null ? (error ? "남은 건수 확인 필요" : "남은 건수 확인 중") : `남은 ${candidateTotal}건`}</span>}
        </h2>
        {kind==="candidates"?<CandidateBatchList revision={String(reload)+'/'+(item?.version??'')} locked={busy||dirty||Boolean(confirmation)} current={item?.id} open={(id,source)=>void select(id,source,true)}>{ordinaryList}</CandidateBatchList>:ordinaryList}
      </aside>
      <section inert={locationBusy} aria-label="선택한 항목 검토" aria-busy={busy} className="min-w-0">
        {kind === "candidates" && nextIndex !== null && !item && candidateTotal !== null && list.length > 0 && <button type="button" className={primaryButton} disabled={busy || dirty} onClick={() => select(list[Math.min(nextIndex, list.length - 1)].id)}>다음 후보 검토</button>}
        {myseoulId ? <MySeoulReviewPanel key={myseoulId} id={myseoulId} onFactOpened={factOpened} onBlocked={setProgramBlocked} onResult={programResult}/> : programId ? <ProgramReviewPanel key={programId} id={programId} onFactOpened={factOpened} onBlocked={setProgramBlocked} onResult={programResult}/> : !item ? <p className="py-6 leading-7 text-info-muted">{busy ? "항목을 불러오는 중입니다." : "목록에서 항목을 선택하면 원문과 검토할 내용을 확인할 수 있습니다."}</p> : <>
          <header className="border-b border-info-rule pb-5">
            <p className="text-sm text-info-status">{statusText[item.status]}</p>
            <h2 ref={detailHeading} tabIndex={-1} className="mt-2 scroll-mt-36 break-keep text-2xl font-bold leading-snug">{item.kind === "facts" ? item.source.title : item.content.titleKo}</h2>
            <p className="mt-3 text-sm leading-6 text-info-muted">{item.kind === "candidates" ? `${candidateSourceName(item.source.name)} · ${item.category ? categories[item.category] : "분류 확인 필요"}` : item.source.name === "seoul_culture_portal" ? "서울문화포털" : item.source.name}</p>
            {item.kind==="facts" && item.collectionReview && <PortalSourceLinks url={item.source.url} review={item.collectionReview}/>}
          </header>
          {publishedMode&&item.kind==='candidates'&&item.status==='published'&&item.publishedId&&<PublishedHomeColor key={item.id+item.version} id={item.id} disabled={operationBusy||filterBlocked||classificationBlocked||aiBlocked||locationBusy||featuredBlocked||fieldsDirty||Boolean(note)||Boolean(confirmation)} onBlocked={setColorBlocked}/>}
          {publishedMode&&item.kind==='candidates'&&item.status==='published'&&item.publishedId&&<PublishedHomeFeatured key={'featured'+item.id+item.version} id={item.id} disabled={operationBusy||filterBlocked||classificationBlocked||aiBlocked||locationBusy||colorBlocked||fieldsDirty||Boolean(note)||Boolean(confirmation)} onBlocked={setFeaturedBlocked}/>}
          {(!publishedMode&&(item.kind==='facts'||item.kind==='candidates'&&item.status==='published'))&&<ClassificationPanel onFestivalSaveTarget={setFestivalSaveTarget} onFestivalQueued={()=>{
            setItem(null);setFacts(null);setFactsTotal(null);setReload(n=>n+1);setNotice('사실 확인을 마치고 AI 작업 대기에 등록했습니다.');
          }} portal={item.kind==='facts'&&item.collectionReview?{review:item.collectionReview,url:item.source.url,body:item.source.body}:undefined} festival={item.kind==='facts'?item.collectionReview?.festival:undefined} key={item.id+item.version} id={item.id} disabled={operationBusy||fieldsDirty||Boolean(confirmation)} onBlocked={setClassificationBlocked} onActive={setClassificationActive} onSaved={async()=>{const data=await call(`/api/admin/review/${item.kind}/${item.id}`);accept(data.item);setReload(n=>n+1);}}/>}
          {item.kind==='facts'&&!classificationActive&&(!item.collectionReview||item.reasons.some(r=>!r.startsWith('portal_')))&&<FactsGuidance item={item.collectionReview?{...item,reasons:item.reasons.filter(r=>!r.startsWith('portal_'))}:item}/>}
          {item.kind === "candidates" ? <CandidateSource key={"source:"+item.id} source={item.source}/> : !item.collectionReview && <details className="my-6 border-b border-info-rule pb-6">
            <summary className="min-h-11 cursor-pointer py-2 font-semibold">원문 확인</summary>
            {source ? <a href={source} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline underline-offset-4">공식 원문 열기 (새 창)</a> : <p className="mt-3 text-info-muted">원문 링크를 제공할 수 없습니다.</p>}
            <p className="mt-3 whitespace-pre-wrap break-words leading-7 text-info-body">{item.source.body || "저장된 원문 본문이 없습니다. 원문 링크에서 확인해 주세요."}</p>
          </details>}
          {item.kind==='candidates'&&item.status==='pending'&&content&&['seoul_reservation','myseoul_program','seoul_culture_portal'].includes(item.source.name)&&<QualityRetryControl>{start=><CandidateQuality source={source} retry={start} key={'quality-'+item.id+item.version} id={item.id} version={item.version} content={content} saved={item.content} change={setContent} locked={locked}/>}</QualityRetryControl>}
          {item.kind === "candidates" && Object.hasOwn(workerSources, item.source.name) && confirmation !== "publish" && <SeoulCandidateCorrection key={item.id + item.version} id={item.id} content={content ?? item.content} savedContent={item.content} onChange={setContent} disabled={locked} />}
          {item.kind === "candidates" && item.festivalSessionNotices===null && <p role="status">후보 생성 당시의 공연 시각 근거를 불러오지 못했습니다.</p>}
          {item.kind === "candidates" && !!item.festivalSessionNotices?.length && <section className="my-5 border-y border-info-rule py-4" aria-label="공연 시각 검수">
            <h3 className="font-semibold">공연 시각 검수 · {item.festivalSessionNotices.length}건</h3>
            <p className="my-2">원문 시각이 달라 초안에서 생략했습니다. 생략을 유지하거나 공식 안내를 확인해 아래 한·일 본문을 편집하세요.</p>
            {item.festivalSessionNotices.map(n=><div className="mt-4" key={n.subject+n.endpoint}><h4 className="font-semibold">{n.subject} · {n.endpoint}</h4>
              <ul className="mt-2 grid gap-3 sm:grid-cols-2">{n.evidence.map((e,i)=><li key={i} className="border-l-2 border-info-rule pl-3">
                <strong>{e.source} · {e.time}</strong><blockquote className="break-words">{e.quote}</blockquote>
              </li>)}</ul></div>)}
          </section>}
          {item.kind === "candidates" && item.contentNotices && <CandidateContentNotices notices={item.contentNotices} />}
          {item.kind === "candidates" && item.programInfo && (item.programInfo.inputChanged && item.source.name !== "myseoul_program" || !publicChange && !publishedMode && !item.programInfo.canPublish) && <div role="status" className="mb-6 leading-7 text-info-status">
            {item.programInfo.inputChanged && item.source.name !== "myseoul_program" ? <p>후보 생성 후 사실이 변경되었습니다. 변경된 세부 항목은 현재 자료로 특정할 수 없습니다. 수정 저장·반려는 가능하지만 게시는 차단됩니다. 사실과 후보의 재대조 기능은 아직 없습니다.</p> : <p>현재 접수 상태·판정 또는 수집원 권한으로 게시할 수 없습니다. 수정 저장·반려는 계속할 수 있습니다.</p>}
            <RegistrationLink/>
          </div>}
          {item.kind === "candidates" && !publishedMode && item.source.name === "myseoul_program" && item.programInfo?.inputChanged && <section className="my-6 border-y border-info-rule py-5" aria-label="원문 변경 확인">
            <h3 className="font-semibold">생성 이후 원문이 변경됨</h3>
            <p className="mt-2 leading-7 text-info-body">{item.programInfo.changeReviewed ? "현재 원문과의 대조를 완료했습니다. 다른 게시 조건은 계속 검사합니다." : publicChange ? "공개 글을 자동 수정하거나 숨기지 않았습니다. 최신 원문과 두 언어의 내용을 대조해 주세요." : "후보를 자동 수정하지 않았습니다. 최신 원문을 확인하고 필요한 내용을 수정하거나 영향 없음을 기록해 주세요."}</p>
            <p className="mt-2 text-sm text-info-body">확인할 항목: {item.programInfo.changedFields?.join(" · ") || "본문 또는 입력 사실 변경"}</p>
            {publicChange && item.publishedSlug && <Link prefetch={false} className="mt-3 inline-flex min-h-11 items-center underline underline-offset-4" href={`/ko/info/${encodeURIComponent(item.publishedSlug)}`} target="_blank" rel="noopener noreferrer">관련 공개 콘텐츠 열기 (새 창)</Link>}
            {!item.programInfo.comparisonAvailable && <p className="mt-2 text-sm text-info-muted">생성 당시 비교 자료가 없어 정확한 변경 비교가 불가능합니다. 공식 원문을 확인해 주세요.</p>}
            <label htmlFor="change-review-note" className="mt-4 block font-semibold">최신 원문 대조·처리 근거</label>
            <textarea id="change-review-note" className={fieldClass} rows={3} maxLength={4000} disabled={busy || Boolean(confirmation)} value={changeNote} onChange={e => setChangeNote(e.target.value)} />
            <p className="mt-2 text-sm leading-6 text-info-muted">수정한 경우 아래 한국어·일본어 편집값을 함께 저장합니다.{publicChange && " 현재 공개 글에 직접 반영됩니다."}</p>
            <button type="button" className={`${secondaryButton} mt-4`} disabled={busy || imageDirty || viewingDirty || Boolean(confirmation) || !changeNote.trim()} onClick={() => void submit({ ...preconditions(), action: "review_change", disposition: contentDirty ? "edited" : "no_impact", note: changeNote, ...(contentDirty && content ? { content } : {}) })}>{busy ? "처리 중…" : fieldsDirty ? publicChange ? "공개 내용 수정·변경 확인" : "수정 저장·변경 확인" : "내용 영향 없음·변경 확인"}</button>
          </section>}
          {item.kind === 'facts' && item.filterInfo && !processed && !classificationActive && <FilterReviewPanel key={item.filterInfo.filterVersion} id={item.id} version={item.version} info={item.filterInfo} disabled={operationBusy || fieldsDirty || Boolean(note) || Boolean(confirmation)} onBlocked={setFilterBlocked} onSaved={async () => { const data = await call(`/api/admin/review/facts/${item.id}`); setItem(data.item); setReload(n => n + 1); setNotice('탐색 정보를 확인·저장했습니다.'); }}/>}
          {item.kind === 'candidates' && <CandidateFilterAlert item={item}/>}
          <form onSubmit={(event) => { event.preventDefault(); if (!item || festivalForm || busy || processed || confirmation || publicChange || publishedMode) return; if (item.kind === "facts" && facts) void submit({ ...preconditions(), action: "save_facts", facts, ...(item.restoredReviewPending ? { confirmRestored: true } : {}) }); else if (content && !invalidImage) void submit({ ...preconditions(), action: "save_candidate", content, ...(viewingDirty ? {viewing} : {}), ...(imageEditable && imageSelection ? { imageSelection } : {}) }); }}>
            {publishedMode && <div className="my-6 border-y border-info-rule py-5">
              <p className="leading-7 text-info-body">제목·요약·이미지·분류·필터·게시 시각은 유지하고 상세 본문만 저장합니다.</p>
              {!publishedEditable && <p role="status" className="mt-3 leading-7 text-info-status">본문 수정에 필요한 최신 공개 상태를 확인하지 못했거나 원문·사실 변경이 있습니다. 원문 변경이 있는 글은 기존 원문 변경 검토 경로에서 수정해 주세요.</p>}
              {item.kind === "candidates" && item.publishedSlug && <Link prefetch={false} className="mt-3 inline-flex min-h-11 items-center underline underline-offset-4" href={`/ko/info/${encodeURIComponent(item.publishedSlug)}`} target="_blank" rel="noopener noreferrer">현재 공개 글 열기 (새 창)</Link>}
              <label htmlFor="published-edit-note" className="mt-4 block font-semibold">본문 수정 사유</label>
              <textarea id="published-edit-note" value={note} onChange={e => setNote(e.target.value)} disabled={locked} className={fieldClass} rows={2} maxLength={4000} aria-invalid={Boolean(errors.note)} aria-describedby={errors.note ? "published-edit-note-error" : undefined} />
              {errors.note && <p id="published-edit-note-error" className="mt-2 text-info-status">{errors.note}</p>}
            </div>}
            {imageEditable && item.kind === "candidates" && item.image && imageSelection && <CandidateImageEditor key={item.id + item.version + ":image"} saved={item.image} value={imageSelection} onChange={setImageSelection} disabled={locked} error={errors.imageUrl} title={content?.titleKo ?? item.content.titleKo} />}
            {item.kind === "candidates" && item.status === "pending" && !item.publishedId && !item.image && <p className="my-6 leading-7 text-info-status">이미지 편집 정보를 불러오지 못했습니다. 현재 이미지 선택은 유지됩니다. 서버 연결을 확인한 뒤 다시 불러와 주세요.</p>}
            {item.kind === "facts" && facts && !classificationActive ? <FactsEditor value={facts} onChange={setFacts} errors={errors} disabled={locked} editableFields={item.editableFields} reasons={item.reasons} sourceUrl={item.source.url} /> : content && <CandidateEditor key={item.id+item.version} value={content} onChange={setContent} errors={errors} disabled={locked} formattedBody bodyOnly={publishedMode} />}
            {viewingEditable && <ProgramViewingEditor value={viewing} onChange={setViewing} disabled={locked}/>}
            {errors.viewing && <p role="alert">{errors.viewing}</p>}
            {fieldsDirty && <p className="mt-6 leading-7 text-info-status">{publishedMode ? "아직 저장하지 않은 본문 변경이 있습니다. 다른 항목으로 이동하려면 저장하거나 수정을 취소해 주세요." : "아직 저장하지 않은 변경이 있습니다. 다른 항목으로 이동하거나 게시하려면 저장하거나 수정을 취소해 주세요."}</p>}
            {!processed && !publishedMode && <div className="my-7 flex flex-wrap gap-3">
              <button type="submit" form={festivalForm?(festivalSaveTarget??"festival-facts-"+item.id):undefined} disabled={festivalForm?!festivalSaveTarget||operationBusy||locationBusy||Boolean(confirmation):publicChange || busy || Boolean(invalidImage) || Boolean(confirmation) || (!fieldsDirty && !(item.kind === "facts" && item.restoredReviewPending) && !(item.kind === "candidates" && item.filterInfo?.changed))} className={primaryButton}>{(festivalForm?operationBusy:busy) ? "처리 중…" : item.kind === "facts" ? "사실 저장·재평가" : "수정 저장"}</button>
              {dirty && <button type="button" className={secondaryButton} disabled={busy} onClick={() => { accept(item); setError(""); setNotice(""); }}>수정 취소</button>}
              {item.kind === "candidates" && item.status === "pending" && <button type="button" className={secondaryButton} disabled={busy || dirty || Boolean(confirmation) || (item.kind === "candidates" && Boolean((item.programInfo && !item.programInfo.canPublish) || (item.filterInfo && !item.filterInfo.canPublish)))} onClick={() => setConfirmation("publish")}>승인하고 게시</button>}
            </div>}
            {publishedMode && <div className="my-7 flex flex-wrap gap-3">
              <button type="button" className={primaryButton} disabled={!publishedEditable || busy || Boolean(confirmation) || !contentDirty || !note.trim()} onClick={() => setConfirmation("save_published_body")}>공개 본문 저장</button>
              {dirty && <button type="button" className={secondaryButton} disabled={busy || Boolean(confirmation)} onClick={() => { accept(item); setError(""); setNotice(""); }}>수정 취소</button>}
            </div>}
          </form>
          {item.kind === "candidates" && <CandidateRegistration key={"registration:"+item.id} item={item} local={mode === "local-fixture"}/>}
          {!processed && !publicChange && !publishedMode && (item.kind === "candidates" || item.excludeAllowed !== false) && <section className="border-t border-info-rule pt-6">
              {item.kind === "facts" && <><h3 className="font-bold">빠른 제외</h3><p className="mt-2 text-sm leading-6 text-info-muted">사유를 자동 기록하고 휴지통으로 이동합니다. 72시간 이내에 복구할 수 있습니다.</p>
              <div className="my-4 flex flex-wrap gap-3">{Object.entries(quickReasons).map(([code, label]) => <button key={code} type="button" className={secondaryButton} disabled={locked || fieldsDirty || Boolean(note)} onClick={() => void submit({ ...preconditions(), action: "exclude", reasonCode: code as QuickReason, note: "" })}>{label} · 제외</button>)}</div></>}
            <h3 className="text-lg font-bold">{item.kind === "facts" ? "부적격으로 제외" : "후보 반려"}</h3>
            <p className="mt-2 leading-7 text-info-muted">{item.kind === "facts" ? "대상이 아니거나 사실을 끝내 확인할 수 없다면 제외 사유를 남겨 주세요." : "공개하기 어려운 후보라면 반려 사유를 남겨 주세요."}</p>
            <label htmlFor="review-note" className="mt-4 block font-semibold">{item.kind === "facts" ? "제외 사유" : "반려 사유"}</label>
            <textarea id="review-note" className={fieldClass} rows={3} value={note} maxLength={item.kind === "facts" ? 500 : 4000} disabled={busy || Boolean(confirmation)} aria-invalid={Boolean(errors.note)} aria-describedby={errors.note ? "note-error" : undefined} onChange={(e) => setNote(e.target.value)} />
            {errors.note && <p id="note-error" className="mt-2 text-sm text-info-status">{errors.note}</p>}
            <button type="button" className={`${secondaryButton} mt-4`} disabled={busy || fieldsDirty || !note.trim() || Boolean(confirmation)} onClick={() => setConfirmation(item.kind === "facts" ? "exclude" : "reject")}>{item.kind === "facts" ? "사유를 남기고 제외" : "사유를 남기고 반려"}</button>
          </section>}
          {confirmation && <section ref={confirmationBox} tabIndex={-1} aria-label="최종 처리 확인" className="mt-8 scroll-mt-36 border-y border-info-rule bg-info-surface px-5 py-6">
            <h3 className="text-xl font-bold">{confirmation === "save_published_body" ? "변경한 본문을 공개 글에 반영할까요?" : confirmation === "publish" ? "저장된 최종 내용으로 게시할까요?" : confirmation === "exclude" ? "이 항목을 제외할까요?" : "이 후보를 반려할까요?"}</h3>
            <p className="mt-3 leading-7 text-info-body">{confirmation === "save_published_body" ? `수정 사유: ${note}. 위 한국어·일본어 본문 변경을 현재 공개 글에 반영하고 이력을 남깁니다.${mode === "local-fixture" ? " 실제 공개 없이 로컬 시험으로 처리됩니다." : ""}` : confirmation === "publish" ? `위에 표시된 한국어·일본어 저장본을 승인하고 게시합니다. 승인자·시각과 게시 이력을 함께 기록합니다.${mode === "local-fixture" ? " 현재는 실제 공개 없이 로컬 시험으로 처리됩니다." : ""}` : `기록할 사유: ${note}`}</p>
            {confirmation === "publish" && item.kind === "candidates" && Object.hasOwn(workerSources, item.source.name) && <SeoulCandidateCorrection key={item.id + item.version} id={item.id} content={item.content} disabled />}
            <div className="mt-5 flex flex-wrap gap-3"><button className={primaryButton} disabled={busy} onClick={confirmAction}>{busy ? "처리 중…" : confirmation === "save_published_body" ? "확인하고 공개 본문 저장" : confirmation === "publish" ? "확인하고 게시" : "확인하고 처리"}</button><button className={secondaryButton} disabled={busy} onClick={() => setConfirmation(null)}>돌아가기</button></div>
          </section>}
        </>}
      </section>
    </div>}
    </div>
  </div></PcWorkerProvider>;
}
