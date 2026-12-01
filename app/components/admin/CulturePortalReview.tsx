import { useId } from 'react';
import { festivalCategoryConflict } from '../../lib/review/festivalDraft';
import { reasonText } from '../../lib/review/presentation';
import { fieldNames, portalCitations, portalLinks, portalSource } from '../../lib/review/portalReading';
import type { PortalReview } from '../../lib/review/portalReading';

export type PortalContext = {review:PortalReview; url:string; body:string};
const linkStyle = 'inline-flex min-h-11 items-center font-semibold underline underline-offset-4';

export function PortalSourceLinks({url,review}:Pick<PortalContext,'url'|'review'>) {
  const {original,homepages} = portalLinks(url,review);
  return <div className="flex flex-wrap gap-x-5">
    {original && <a className={linkStyle} href={original} target="_blank" rel="noopener noreferrer">서울문화포털 원문 열기</a>}
    {homepages.map(link=><a key={link} className={linkStyle} href={link} target="_blank" rel="noopener noreferrer">행사 홈페이지 열기{homepages.length>1&&' · '+new URL(link).hostname}</a>)}
    {!original && <p className="py-2 text-info-muted">수집된 서울문화포털 원문 주소가 없습니다.</p>}
  </div>;
}

export default function CulturePortalReview({review,url='',body='',reasons=[],fieldAction}:Partial<Omit<PortalContext,'review'>>&{review:PortalReview;reasons?:string[];fieldAction?:(field:string)=>React.ReactNode}) {
  const prefix = useId();
  const source = portalSource(review,body);
  const {original,homepages} = portalLinks(url,review);
  const officialPage=homepages[0]??original;
  const categoryWarning=review.festival && festivalCategoryConflict(review.festival);
  const questions=review.issues
    .filter(issue=>!(issue.code==='portal_image_evidence'&&issue.field==='poster_text'&&source.posters.length))
    .map(issue=>({issue,citations:portalCitations(issue,source.posters,review)}));
  const extraEvidence=[...new Set(questions.flatMap(q=>q.citations.flatMap(c=>c.full&&!source.body.includes(c.full)?[c.full]:[])))];
  function evidenceLink(id:string,label:string) {
    return <a className="underline underline-offset-4" href={'#'+id} onClick={e=>{
      const target=document.getElementById(id), panel=target?.closest('details');
      if(panel&&target){e.preventDefault();panel.open=true;target.focus();target.scrollIntoView({block:'center'});}
    }}>{label}</a>;
  }
  function posterLink(index:number,label:string) {
    return evidenceLink(prefix+'-alt-'+index,label);
  }
  const covered = new Set(['portal_facts_review',...review.issues.map(i=>i.code)]);
  if(review.matches.length) covered.add('portal_duplicate_suspected');
  if(review.outcome==='change_review') covered.add('portal_source_changed');
  return <section className="my-5 min-w-0 space-y-4 [overflow-wrap:anywhere]" aria-label="서울문화포털 수집 검토">
    <h3 className="font-bold">원문에서 확인할 질문</h3>
    {review.outcome==='change_review'&&<p role="status" className="text-info-status">새 원문 변경을 기록했습니다. 기존 저장값·운영자 판단과 대조하세요.</p>}
    {questions.map(({issue,citations},i)=>{
      const hoursConflict=issue.code==='portal_information_conflict'&&issue.field==='hours';
      const booking=issue.code==='portal_booking_unknown';
      const question=hoursConflict?'운영 시간은 각각 어떤 활동과 요일에 적용되나요?':
        booking?'어떤 활동에 예약이 필요한가요?':
        issue.code==='portal_scope_unconfirmed'?'문화·체험 행사에 해당하나요?':
        ['portal_information_conflict','portal_missing_information'].includes(issue.code)
          ? (fieldNames[issue.field]??issue.field)+' · '+reasonText(issue.code).title : reasonText(issue.code).title;
      const posterRefs=[...new Set(citations.flatMap(c=>c.poster===undefined?[]:[c.poster]))];
      const comparison=citations.map((c,j)=><li key={j} className="leading-6">
        <span className="text-info-muted">{c.source}</span> · {c.quote}
        {c.full&&<> {evidenceLink(source.body.includes(c.full)?prefix+'-body':prefix+'-extra-'+extraEvidence.indexOf(c.full),'인용 근거 전체 보기')}</>}
      </li>);
      return <section key={i} className="border-t border-info-rule pt-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h4 className="font-semibold">{question}</h4>
          {posterRefs.map(index=><span key={index} className="text-sm">{posterLink(index,posterRefs.length===1?'포스터 원문 보기':'포스터 원문 '+(index+1)+' 보기')}</span>)}
          {booking&&officialPage&&<a className="text-sm underline underline-offset-4" target="_blank" rel="noopener noreferrer" href={officialPage}>{homepages.length?'행사 홈페이지에서 확인':'서울문화포털 원문에서 확인'}</a>}
        </div>
        {hoursConflict&&citations.length>0?<ul className="mt-1 border-l-2 border-info-rule pl-3 text-sm">{comparison}</ul>:
          citations.some(c=>c.poster===undefined)&&<details className="text-sm"><summary className="cursor-pointer underline">수집 근거 보기</summary><ul>{comparison}</ul></details>}
        {!citations.length&&(!booking||!officialPage)&&<p className="text-sm text-info-muted">{!issue.evidence.length?'수집된 근거 없음 · ':''}{officialPage?'공식 원문에서 확인하세요.':'보존된 원문을 확인하세요.'}</p>}
        {fieldAction?.(issue.field)}
      </section>;
    })}
    {review.matches.length>0&&<div><h4 className="font-semibold">중복 비교 대상</h4><ul>{review.matches.map(m=><li key={m.id}>{m.title} · {m.source} · {m.kind==='same_official_identity'?'같은 공식 상세 식별자':'별도 행사·회차인지 확인'}<br/><code className="text-xs">{m.id}</code></li>)}</ul></div>}
    {[...new Set(reasons)].filter(r=>!covered.has(r)).map(r=><p key={r}>{reasonText(r).title} · {reasonText(r).help}</p>)}
    {review.festival?.periodConflict&&<p>전체 개최 기간을 원문과 대조해 주세요.</p>}
    {categoryWarning&&<p>{categoryWarning}</p>}
    {review.festival&&<details className="border-t border-info-rule pt-2"><summary className="cursor-pointer py-2 font-semibold">공식 축제 목록의 기본 정보</summary>
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        <dt>원문 분류</dt><dd>{review.festival.category||'미기재'}</dd>
        {review.festival.fields.map((f,i)=><div key={i} className="contents"><dt>{fieldNames[f.field]}</dt><dd className="whitespace-pre-line">{f.field==='period'?f.value.replace(/\s*[~～]\s*/g,' ~ '):f.value}</dd></div>)}
      </dl>
    </details>}
    {source.posters.length>0&&<details className="border-y border-info-rule py-2">
      <summary className="cursor-pointer py-2 font-semibold">포스터 대체문구 원문 보기</summary>
      <p className="mb-2 text-sm text-info-muted">수집된 대체문구입니다. 실제 이미지와 대조하려면 서울문화포털 원문을 확인하세요.</p>
      <ol className="space-y-3">{source.posters.map((value,i)=><li key={i} id={prefix+'-alt-'+i} tabIndex={-1} className="scroll-mt-28"><strong>대체문구 {i+1}</strong><p className="whitespace-pre-wrap">{value}</p></li>)}</ol>
    </details>}
    {source.body&&<details><summary className="cursor-pointer py-2 font-semibold">수집된 원문 본문 보기</summary><p id={prefix+'-body'} tabIndex={-1} className="whitespace-pre-wrap leading-7">{source.body}</p></details>}
    {extraEvidence.length>0&&<details><summary className="cursor-pointer py-2 font-semibold">수집 시 비교한 근거 원문 보기</summary>
      {extraEvidence.map((v,i)=><p key={i} id={prefix+'-extra-'+i} tabIndex={-1} className="whitespace-pre-wrap leading-7">{v}</p>)}</details>}
  </section>;
}
