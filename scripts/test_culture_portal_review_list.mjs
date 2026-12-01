import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { reviewDatabase } from './review_queue_test_fixture.mjs';

// The Python collector sees a synthetic list and detail. Replay its observation
// through the real SQL functions in an isolated, in-memory PostgreSQL database.
const scripts = new URL('./', import.meta.url);
const python = process.env.MACHIMOA_TEST_PYTHON || 'python';
const observation = JSON.parse(execFileSync(python, ['-B', '-X', 'utf8', '-c', [
  'from test_culture_portal import Fake',
  'import json',
  'collector = Fake()',
  'collector.run()',
  "args, = [args for name, args in collector.calls if name == 'observe_culture_portal_event']",
  'print(json.dumps(args))',
].join('\n')], { cwd: scripts, encoding: 'utf8' }));

const { db, query, rpc, source, job } = await reviewDatabase();
const apply = async name => db.exec((await readFile(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8')).replaceAll('\r\n', '\n'));
const facts = () => rpc('admin_review_list', ['facts', 0, 25]);
const queue = () => rpc('admin_review_ai_queue', [0, 25, '{}']);
try {
  await apply('20261002000100_admin_review_trash.sql');
  await apply('20261002000200_admin_review_trash_publication.sql');
  await apply('20261002000300_myseoul_program_contract.sql');
  await apply('20261002000400_myseoul_program_ai.sql');
  const queuedIds = [];
  for (const origin of ['seoul_reservation', 'myseoul_program']) {
    queuedIds.push(await job(await source('waiting-' + origin, origin)));
  }
  const before = await queue();
  assert.deepEqual(before.items.map(row => row.jobId).sort(), queuedIds.sort());

  // Exercise the same detail wrapper used by main for general viewing.
  // Only its dependency (the candidate column) and definition are needed here.
  const outings = await readFile(new URL('../supabase/migrations/20261126104626_program_outings.sql', import.meta.url), 'utf8');
  await db.exec('alter table machimoa_review.curation_candidates add column general_viewing jsonb');
  const wrapper = outings.slice(outings.indexOf('alter function machimoa_review.admin_review_item'), outings.indexOf('create function public.admin_review_save_candidate_viewing'));
  await db.exec(wrapper);
  await apply('20261127045726_seoul_culture_portal_collection.sql');
  assert.deepEqual(await facts(), []);
  await query("update machimoa_review.ingest_sources set enabled=true where source_id='seoul_culture_portal' and not enabled and permission_status='testing_only'");
  const [{run_id}] = await query("select run_id from public.start_ingest_run('seoul_culture_portal', 900)");
  const observe = () => rpc('observe_culture_portal_event', [run_id, observation.p_event, observation.p_review]);
  const first = await observe();
  assert.equal(first.outcome, 'new_review');
  assert.equal(first.reviewQueued, true);
  const snapshot = await facts();
  const [row] = snapshot;
  assert.equal(snapshot.length, 1);
  assert.equal(row.id, first.sourceItemId);
  assert.equal(row.title, observation.p_event.title);
  assert.equal(row.sourceName, 'seoul_culture_portal');
  assert.equal((await observe()).outcome, 'unchanged');
  assert.deepEqual(await facts(), snapshot);
  const detail = await rpc('admin_review_detail', ['facts', row.id]);
  assert.equal(detail.collectionReview.observedRevision, observation.p_event.revision_hash);
  assert.equal(detail.aiStatus, 'blocked');
  assert.equal(detail.collectionReview.festival, undefined);
  // Install the deployed classification-reasons wrapper. The unrelated native
  // evaluator is a deterministic stand-in in this reduced, network-free database.
  await db.exec("create function machimoa_review.classification_reasons_before_seoul_event_status(uuid,jsonb) returns text[] language sql as $$select array['synthetic_native']::text[]$$");
  const statusPatch = await readFile(new URL('../supabase/migrations/20261012153524_seoul_reclassified_event_status.sql',import.meta.url),'utf8');
  await db.exec(statusPatch.slice(statusPatch.indexOf('create or replace function machimoa_review.classification_reasons('),statusPatch.indexOf('commit;')));
  const reasons = sid => query("select machimoa_review.classification_reasons($1,'{}'::jsonb) as codes",[sid]).then(r=>r[0].codes);
  await query("update machimoa_review.processing_jobs set reason_codes=array['portal_facts_review','portal_booking_unknown','portal_program_conditions'] where source_item_id=$1",[row.id]);
  assert.deepEqual(await reasons(row.id),['synthetic_native']);
  // Nine synthetic legacy-format rows. IDs match the first run; the values here
  // exercise compatibility and are not reads of the nine production records.
  const legacyRows = [];
  for(const key of ['158568','158899','159961','160011','160315','160276','160338','160015','160382']){
    const event={...observation.p_event,external_key:key,title:'합성 축제 '+key,
      source_url:observation.p_event.source_url.replace('cultcode='+observation.p_event.external_key,'cultcode='+key),
      revision_hash:key.padEnd(64,'a')};
    const created=await rpc('observe_culture_portal_event',[run_id,event,observation.p_review]);
    assert.equal(created.outcome,'new_review');
    const old=await rpc('admin_review_detail',['facts',created.sourceItemId]);
    assert.equal(old.collectionReview.festival,undefined);
    legacyRows.push(old);
  }
  const beforeMigration = await rpc('admin_review_detail',['facts',row.id]);
  await apply('20261130074830_culture_portal_festival_review_evidence.sql');
  const readDetail = () => rpc('admin_review_detail', ['facts', row.id]);
  const upgraded = await readDetail();
  const { festival, ...oldReview } = upgraded.collectionReview;
  assert.deepEqual({...upgraded, collectionReview: oldReview}, beforeMigration);
  assert.deepEqual(await reasons(row.id),['portal_booking_unknown','portal_program_conditions','synthetic_native']);
  for(const {id} of await query("select id from machimoa_review.source_items where source_id in ('seoul_reservation','myseoul_program')"))
    assert.deepEqual(await reasons(id),['synthetic_native']);
  assert.equal(festival.category, observation.p_event.source_category);
  assert.deepEqual(festival.fields, observation.p_event.evidence.filter(e => e.origin === 'structured' &&
    ['venue','period','hours','audience','fee'].includes(e.field)).map(({field,value}) => ({field,value})));
  assert.equal(festival.facilityOnly, false);
  assert.equal(festival.periodConflict, false);
  for(const old of legacyRows){
    const reread=await rpc('admin_review_detail',['facts',old.id]);
    const {festival, ...review}=reread.collectionReview;
    assert.ok(festival.fields.some(e=>e.field==='period'));
    assert.deepEqual({...reread,collectionReview:review},old);
  }
  assert.deepEqual((await facts()).map(r=>r.id).sort(), [row.id,...legacyRows.map(r=>r.id)].sort());
  // Isolated negative fixtures share the same legacy row shape. Roll each back after the read.
  async function withSourceVariant(eventPatch, reviewPatch, expected) {
    await db.transaction(async tx => {
      await tx.query('update machimoa_review.culture_portal_observations set event=event || $1::jsonb, review=review || $2::jsonb where external_key=$3',
        [JSON.stringify(eventPatch),JSON.stringify(reviewPatch),observation.p_event.external_key]);
      await tx.exec('set local role service_role');
      const read = await tx.query("select public.admin_review_detail('facts',$1) as detail",[row.id]);
      expected(read.rows[0].detail.collectionReview.festival);
      await tx.rollback();
    });
  }
  await withSourceVariant({list_category:'EXHIBITION'}, {}, v=>assert.equal(v,undefined));
  await withSourceVariant({contract:'unknown-contract'}, {}, v=>assert.equal(v,undefined));
  await withSourceVariant({title:'서울광장 스케이트장',description:'겨울 시즌 행사입니다.'}, {}, v=>assert.equal(v.facilityOnly,false));
  await withSourceVariant({description:'상설 시설 이용 안내입니다.'}, {}, v=>assert.equal(v.facilityOnly,true));
  await withSourceVariant({description:'상설 시설 이용 안내. 겨울 축제 기간에는 빙상 공연이 열립니다.'}, {}, v=>assert.equal(v.facilityOnly,false));
  await withSourceVariant({description:'상설 시설 이용 안내. 별도 행사는 없습니다.'}, {}, v=>assert.equal(v.facilityOnly,true));
  await withSourceVariant({description:'전체 축제 기간: 2026-11-14 ~ 2026-11-30'}, {}, v=>assert.equal(v.periodConflict,true));
  await withSourceVariant({description:'전시 상시 운영. 세부 프로그램 기간: 2026-11-14 ~ 2026-11-14'}, {}, v=>assert.equal(v.periodConflict,false));
  await withSourceVariant({}, {issues:[{code:'portal_information_conflict',field:'period'}]}, v=>assert.equal(v.periodConflict,true));
  const beforeLinks = await readDetail();
  await apply('20261201101700_culture_portal_review_homepage.sql');
  const afterLinks = await readDetail();
  const { officialLinks, ...rest } = afterLinks.collectionReview;
  assert.deepEqual(officialLinks, observation.p_event.official_links);
  assert.deepEqual({...afterLinks,collectionReview:rest}, beforeLinks);
  assert.deepEqual((await queue()).items, before.items);
  const jobs = await query('select processing_stage, status from machimoa_review.processing_jobs where source_item_id=$1', [row.id]);
  assert.deepEqual(jobs, [{processing_stage: 'content_review', status: 'queued'}]);
  console.log('PASS festival facts 0 -> 1 -> 1; 9 legacy-format reopens kept revisions, history and facts; booking and programme reasons preserved; original AI queue unchanged');
} finally {
  await db.close();
}
