import { emptyContentFilters } from '../contentFilters';
import type { ClassificationDetail } from './classification';
import type { FestivalEvidence } from './contracts';

export function festivalCategoryConflict(source: FestivalEvidence) {
  if (source.facilityOnly) return '공식 축제 목록에 있지만 상세 본문에서 확인되는 내용은 상설 시설 이용 안내뿐입니다.';
  if (source.category.trim() && !/^축제(?:$|\s*[-/·])/.test(source.category.trim())) {
    return `공식 축제 목록과 상세 분류(${source.category || '미기재'})를 대조해 주세요.`;
  }
  return '';
}

function validDay(day: string) {
  const date = new Date(day + 'T00:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === day;
}

function sourcePeriod(source: FestivalEvidence) {
  const periods = new Set(source.fields.filter(f => f.field === 'period').map(f => f.value.replace(/\s/g,'')));
  if (source.periodConflict || periods.size !== 1) return null;
  const match = /^(\d{4}-\d{2}-\d{2})~(\d{4}-\d{2}-\d{2})$/.exec([...periods][0]);
  if (!match || !validDay(match[1]) || !validDay(match[2]) || match[1] > match[2]) return null;
  return {start:match[1], end:match[2]};
}

// Prepare only a draft. The stored classification is used for mode, version and save.
export function festivalDraft(item: ClassificationDetail, source?: FestivalEvidence): ClassificationDetail {
  if (!source || source.revision !== item.revision || item.active || item.classificationVersion !== 0 ||
      (item.category && item.category !== 'event')) return item;
  const suggestEvent = !item.category && !festivalCategoryConflict(source);

  const existing = item.drafts?.event;
  const facts = {...(existing?.facts ?? item.facts), category:'event' as const, productType:'event_program' as const};
  const filters = structuredClone(existing?.filters ?? emptyContentFilters('event'));
  if (filters.schedule.status === 'unknown') {
    // Preserve a saved period as a pair. Never splice an operator's endpoint into a source range.
    const saved = [item.facts, facts].find(f => f.eventStart || f.eventEnd);
    const period = saved ? {start:saved.eventStart, end:saved.eventEnd} : sourcePeriod(source);
    if (period && validDay(period.start) && validDay(period.end) && period.start <= period.end) {
      filters.schedule = {status:'known',value:{kind:'continuous',recurrence:null,occurrences:[{
        start:{value:period.start,precision:'day'},end:{value:period.end,precision:'day'}
      }]}};
    }
  }
  return {...item,...(suggestEvent ? {suggestedCategory:'event' as const} : {}),drafts:{...item.drafts,event:{facts,filters}}};
}
