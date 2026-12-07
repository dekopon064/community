import { reasonText } from './presentation';
import { fieldNames, portalCitations, portalSource, type PortalReview } from './portalReading';

type Issue = PortalReview['issues'][number];
function title(issue: Issue) {
  switch (issue.code) {
    case 'portal_facts_review':
    case 'portal_scope_unconfirmed': return '문화·체험 행사에 해당하나요?';
    case 'portal_booking_unknown': return '어떤 활동에 예약이 필요한가요?';
    case 'portal_image_evidence': return '포스터에서 따로 확인할 안내가 있나요?';
    case 'portal_duplicate_suspected': return '비교 대상과 다른 행사인가요?';
    case 'portal_information_conflict':
      if (issue.field === 'hours') return '운영 시간은 각각 어떤 활동과 요일에 적용되나요?';
  }
  return [fieldNames[issue.field], reasonText(issue.code).title].filter(Boolean).join(' · ');
}

export function portalQuestions(review: PortalReview, body: string, reasons: string[]) {
  const source = portalSource(review, body);
  const issues = new Map<string, Issue>();
  function add(issue: Issue) {
    if (issue.code === 'portal_facts_review' || issue.code === 'portal_scope_unconfirmed') {
      issue = {...issue, code:'portal_scope_unconfirmed', field:'scope'};
    }
    const key = issue.code + ':' + issue.field;
    const existing = issues.get(key);
    issues.set(key, {...issue, evidence: [...new Set([...(existing?.evidence ?? []), ...issue.evidence])]});
  }
  for (const issue of review.issues) add(issue);
  for (const code of reasons) {
    if (code === 'portal_facts_review' || review.issues.some(issue => issue.code === code)) continue;
    add({code, field: '', evidence: []});
  }
  if (reasons.includes('portal_facts_review') && !issues.has('portal_scope_unconfirmed:scope')) {
    add({code: 'portal_facts_review', field: 'scope', evidence: review.festival?.category ? [review.festival.category] : []});
  }
  const rows = [...issues].map(([key, issue]) => ({
    key, issue, title: title(issue), citations: portalCitations(issue, source.posters, review, source.body),
  }));
  // An image flag is covered only when every referenced poster is available
  // beside a concrete question. Keep independent poster evidence actionable.
  const cited = new Set(rows.filter(row => row.issue.code !== 'portal_image_evidence').flatMap(row => row.citations.flatMap(c => c.poster === undefined ? [] : [source.posters[c.poster]])));
  return rows.filter(({issue}) => issue.code !== 'portal_image_evidence' || !issue.evidence.length || !issue.evidence.every(p => cited.has(p)));
}
