"use client";
import {ReviewStatus,reviewAttention} from './ReviewStates';

import { createContext, useContext } from "react";
import type { ReactNode } from "react";
import BodyEditor from './BodyEditor';
import type { Facts, CandidateContent } from "@/app/lib/review/contracts";
import { categories } from "@/app/lib/review/presentation";
const FactContext = createContext<{editable: (keyof Facts)[];prefix:string;missing?:string[];saved?:Facts;current?:Facts;confirmed?:boolean} | null>(null);

export const DraftEvidence = createContext<(field:string)=>ReactNode>(()=>null);
export function ReviewFieldEvidence({field}:{field:string}) {
  return useContext(DraftEvidence)(field);
}
export const fieldClass = "mt-2 block min-h-11 w-full rounded-lg border border-info-rule bg-info-surface px-3 py-2 text-base text-primary-text disabled:opacity-60";
export const primaryButton = "inline-flex min-h-12 items-center justify-center rounded-xl bg-ink px-5 py-3 font-semibold text-canvas-white hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-45";
export const secondaryButton = "inline-flex min-h-12 items-center justify-center rounded-xl border border-info-rule px-5 py-3 font-semibold text-ink hover:bg-info-surface disabled:cursor-not-allowed disabled:opacity-45";

export function OptionalReviewText({id,label,value,onChange,disabled,maxLength=4000,rows=3,help,error}:{id:string;label:string;value:string;onChange:(value:string)=>void;disabled?:boolean;maxLength?:number;rows?:number;help?:string;error?:string}) {
  return <details data-optional-review-input className="min-w-0" onKeyDown={e=>{
    if(e.key==='Escape'&&!e.currentTarget.closest('[data-classification-row],[data-program-row],[data-myseoul-row]')){e.preventDefault();e.currentTarget.open=false;e.currentTarget.querySelector('summary')?.focus();}
  }}><summary className="min-h-11 cursor-pointer py-2 font-semibold">{label} 추가 (선택){value.trim()&&<span className="ml-2 text-sm font-normal text-info-muted">내용 있음</span>}</summary>
    <label htmlFor={id} className="mt-2 block font-semibold">{label} (선택)</label>
    {help&&<p id={`${id}-help`} className="mt-1 text-sm leading-6 text-info-muted">{help}</p>}
    <textarea id={id} className={fieldClass} disabled={disabled} maxLength={maxLength} rows={rows} value={value} onChange={e=>onChange(e.target.value)} aria-invalid={Boolean(error)} aria-describedby={[help?`${id}-help`:'',error?`${id}-error`:''].filter(Boolean).join(' ')||undefined}/>
    {error&&<p id={`${id}-error`} className="mt-2 text-sm text-info-status">{error}</p>}
  </details>;
}

function Field({ name, label, help, error, children }: { name: string; label: string; help?: string; error?: string; children: ReactNode }) {
  const context = useContext(FactContext);
  if (context && !context.editable.includes(name as keyof Facts)) return null;
  const id=(context?.prefix??"")+name;
  const needs = context?.missing?.includes(name);
  const changed = context?.saved && context.current && JSON.stringify(context.saved[name as keyof Facts]) !== JSON.stringify(context.current[name as keyof Facts]);
  if(name==="evidence")return <div>{children}</div>;
  return <div className={needs ? reviewAttention : undefined}>
    <label htmlFor={id} className="block font-semibold">{label}{context?.missing&&<ReviewStatus needed={Boolean(needs)} confirmed={Boolean(context.confirmed&&!changed)} changed={Boolean(changed)}/>}</label>
    {context?.missing && <p className="mt-2 font-semibold leading-6">{needs?`${label} 값과 원문 근거를 확인해 주세요.`:context.confirmed&&!changed?"서버에서 확인한 저장값입니다.":"현재 입력값입니다. 저장 전 원문 근거를 확인해 주세요."}</p>}
    {help && <p id={`${id}-help`} className="mt-1 text-sm leading-6 text-info-muted">{help}</p>}
    {children}
    {context?.prefix==="classification-"&&<ReviewFieldEvidence field={name}/>}
    {error && <p id={`${id}-error`} className="mt-2 text-sm text-info-status">{error}</p>}
  </div>;
}
export function FactsEditor({ value, onChange, errors, disabled, editableFields, idPrefix="", missing, saved, confirmed }: { value: Facts; onChange: (value: Facts) => void; errors: Record<string, string>; disabled: boolean; editableFields?: (keyof Facts)[]; reasons?: string[]; sourceUrl?: string; idPrefix?:string; missing?:string[]; saved?:Facts; confirmed?:boolean }) {
  function set(key: keyof Facts, next: string | string[]) { onChange({ ...value, [key]: next }); }
  const blocked = (name: keyof Facts) => disabled || Boolean(editableFields && !editableFields.includes(name));
  const attrs = (name: keyof Facts) => ({ id: idPrefix+name, className: fieldClass, disabled: blocked(name), "aria-invalid": Boolean(errors[name]), "aria-describedby": `${idPrefix}${name}-help ${errors[name] ? `${idPrefix}${name}-error` : ""}`.trim() });
  const regional = value.productType !== "living_guide";
  const deadline = value.category === "policy" || value.category === "program";
  return <FactContext.Provider value={{editable: editableFields ?? Object.keys(value) as (keyof Facts)[],prefix:idPrefix,missing,saved,current:value,confirmed}}><div className="space-y-8">
    <h3 className="font-semibold">확인한 사실 입력</h3>
    <div className="grid gap-6 sm:grid-cols-2">
      <Field name="productType" label="정보 성격" help="공개 카테고리와 구분되는 검토용 분류입니다." error={errors.productType}>
        <select {...attrs("productType")} value={value.productType} onChange={(e) => set("productType", e.target.value)}>
          <option value="" disabled>선택해 주세요</option><option value="event_program">행사·프로그램</option><option value="policy_reference">정책 참고자료</option><option value="living_guide">생활 안내</option>
        </select>
      </Field>
      <Field name="category" label="공개 카테고리" help="독자가 공개 사이트에서 찾을 분류입니다." error={errors.category}>
        <select {...attrs("category")} value={value.category} onChange={(e) => onChange({ ...value, category: e.target.value as Facts["category"], ...(editableFields ? {} : { deadlineKind: "", deadlineOn: "" }), ...(!editableFields || editableFields.includes("eventStart") ? { eventStart: "" } : {}), ...(!editableFields || editableFields.includes("eventEnd") ? { eventEnd: "" } : {}) })}>
          <option value="" disabled>선택해 주세요</option>{Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </Field>
    </div>
    {regional && <>
      <Field name="scope" label="신청·이용 대상 지역" help="개최 장소가 아니라 누가 신청하거나 이용할 수 있는지 확인하세요." error={errors.scope}>
        <select {...attrs("scope")} value={value.scope} onChange={(e) => onChange({ ...value, scope: e.target.value as Facts["scope"], ...(!editableFields || editableFields.includes("regions") ? { regions: [] } : {}) })}>
          <option value="unknown" disabled>선택해 주세요</option><option value="nationwide">전국</option><option value="specific">특정 지역</option>
        </select>
      </Field>
      {value.scope === "specific" && (!editableFields || editableFields.includes("regions")) && <fieldset id={idPrefix+"regions"} aria-describedby={errors.regions ? idPrefix+"regions-error" : undefined}>
        <legend className="font-semibold">대상 지역 선택</legend>
        <div className="mt-2 grid grid-cols-2 gap-x-4 sm:grid-cols-3">
          {Object.entries({ "11": "서울", "28": "인천", "41": "경기", "26": "부산", "27": "대구", "29": "광주", "30": "대전", "31": "울산", "36": "세종", "42": "강원", "43": "충북", "44": "충남", "45": "전북", "46": "전남", "47": "경북", "48": "경남", "50": "제주" }).map(([code, label]) =>
            <label key={code} className="flex min-h-11 cursor-pointer items-center gap-3 text-info-body"><input type="checkbox" disabled={blocked("regions")} className="size-5 accent-ink" checked={value.regions.includes(code)} onChange={(e) => set("regions", e.target.checked ? [...value.regions, code] : value.regions.filter((r) => r !== code))} />{label}</label>)}
        </div>{errors.regions && <p id={idPrefix+"regions-error"} className="text-sm text-info-status">{errors.regions}</p>}
      </fieldset>}
      <Field name="evidence" label="대상 지역의 원문 근거" help="공식 원문의 신청 자격 문구를 입력해 주세요. 최대 500자입니다." error={errors.evidence}>
        <OptionalReviewText id={idPrefix+"evidence"} label="대상 지역의 원문 근거" value={value.evidence} onChange={next=>set("evidence",next)} disabled={blocked("evidence")} maxLength={500} help="필요하면 원문 인용을 보충합니다. 입력하지 않아도 선택한 사실값으로 저장합니다." error={errors.evidence}/>
      </Field>
    </>}
    {value.productType === "policy_reference" && <Field name="foreignEligibility" label="외국인 거주자의 신청 자격" help="원문이 불명확하면 추측하지 말고 확인 필요로 남겨 주세요." error={errors.foreignEligibility}>
      <select {...attrs("foreignEligibility")} value={value.foreignEligibility} onChange={(e) => set("foreignEligibility", e.target.value)}><option value="unknown" disabled>선택해 주세요</option><option value="eligible">신청 가능</option><option value="ineligible">신청 불가</option></select>
    </Field>}
    <Field name="delivery" label="진행 방식" help="온라인이라는 이유만으로 이용 대상 지역을 전국으로 판단하지 않습니다." error={errors.delivery}>
      <select {...attrs("delivery")} value={value.delivery} onChange={(e) => set("delivery", e.target.value)}><option value="unknown" disabled>선택해 주세요</option><option value="online">온라인</option><option value="offline">오프라인</option><option value="hybrid">온·오프라인 병행</option></select>
    </Field>
    {deadline && <div className="grid gap-6 sm:grid-cols-2">
      {value.category === "policy" && <Field name="deadlineKind" label="신청 마감" help="행사 개최일과 구분해 주세요." error={errors.deadlineKind}>
        <select {...attrs("deadlineKind")} value={value.deadlineKind} onChange={(e) => onChange({ ...value, deadlineKind: e.target.value as Facts["deadlineKind"], ...(!editableFields || editableFields.includes("deadlineOn") ? { deadlineOn: "" } : {}) })}><option value="" disabled>선택해 주세요</option><option value="fixed">마감일 있음</option><option value="none">정해진 마감 없음</option><option value="closed">이미 접수 종료</option></select>
      </Field>}
      {(value.category === "program" || value.deadlineKind === "fixed") && <Field name="deadlineOn" label="신청 마감일" help="한국 날짜를 기준으로 입력합니다." error={errors.deadlineOn}><input {...attrs("deadlineOn")} required={value.category === "program"} type="date" value={value.deadlineOn} onChange={(e) => onChange({...value,deadlineKind:"fixed",deadlineOn:e.target.value})} /></Field>}
    </div>}
    {value.category === "event" && <div className="grid gap-6 sm:grid-cols-2">
      <Field name="eventStart" label="행사 시작일" help="접수 기간이 아닌 실제 개최 기간입니다." error={errors.eventStart}><input {...attrs("eventStart")} type="date" value={value.eventStart} onChange={(e) => set("eventStart", e.target.value)} /></Field>
      <Field name="eventEnd" label="행사 종료일" help="하루 행사라면 시작일과 같은 날짜입니다." error={errors.eventEnd}><input {...attrs("eventEnd")} type="date" value={value.eventEnd} onChange={(e) => set("eventEnd", e.target.value)} /></Field>
    </div>}
    <p className="text-sm leading-6 text-info-muted">사실을 저장하면 남은 사유와 AI 대기 여부를 다시 확인합니다. 여기서 AI를 실행하거나 콘텐츠를 게시하지 않습니다.</p>
  </div></FactContext.Provider>;
}

export function CandidateEditor({ value, onChange, errors, disabled, formattedBody=false, bodyOnly=false }: { value: CandidateContent; onChange: (value: CandidateContent) => void; errors: Record<string, string>; disabled: boolean; formattedBody?:boolean; bodyOnly?:boolean }) {
  return <div className="grid gap-10 xl:grid-cols-2">
    {([{ name: "한국어", lang: "ko", suffix: "Ko" }, { name: "일본어", lang: "ja", suffix: "Ja" }] as const).map(({ name, lang, suffix }) => <fieldset key={lang} lang={lang} className="min-w-0 space-y-6">
      <legend className="mb-4 border-b border-info-rule pb-3 text-xl font-bold" lang="ko">{name} 내용</legend>
      {([{ prefix: "title", label: "제목", max: 300, rows: 2 }, { prefix: "summary", label: "요약", max: 1000, rows: 4 }, { prefix: "content", label: "상세", max: 200000, rows: 14 }] as const).map(({ prefix, label, max, rows }) => {
        const key = `${prefix}${suffix}` as keyof CandidateContent;
        if(prefix==='content'&&formattedBody)return <BodyEditor key={key} id={key} label={`${name} 상세`} locale={lang}
          value={value[key]} onChange={next=>onChange({...value,[key]:next})} disabled={disabled} error={errors[key]}/>;
        return <Field key={key} name={key} label={`${name} ${label}`} error={errors[key]}>
          <textarea id={key} aria-invalid={Boolean(errors[key])} aria-describedby={errors[key] ? `${key}-error` : undefined} className={`${fieldClass} resize-y leading-7`} disabled={disabled || bodyOnly && prefix !== 'content'} maxLength={max} rows={rows} value={value[key]} onChange={(e) => onChange({ ...value, [key]: e.target.value })} />
        </Field>;
      })}
    </fieldset>)}
  </div>;
}
