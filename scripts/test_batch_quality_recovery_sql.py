"""Run the production migration and its RPCs on a disposable network-none PostgreSQL DB."""
import json
from pathlib import Path
from uuid import uuid4
from test_seoul_culture_external_links_sql import CONTAINER, docker

ROOT=Path(__file__).resolve().parents[1]
M=ROOT/'supabase/migrations'


def verify(name):
    def sql(query):
        return docker(['exec','-i',CONTAINER,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',name],query)
    baseline=(ROOT/'scripts/test_review_assistance_sql.mjs').read_text(encoding='utf-8').split('await db.exec(`',1)[1].split('`);',1)[0]
    # The isolated postgres cluster already has the standard Supabase database roles.
    sql(baseline.replace('create role anon; create role authenticated; create role service_role;', ''))
    sql((M/'20261202115533_review_assistance.sql').read_text(encoding='utf-8'))
    validator=(M/'20261117114500_program_ai_failure_detail.sql').read_text(encoding='utf-8').split('create function machimoa_review.valid_program_failure_detail',1)[1].split('create function machimoa_review.fail_program_with_detail',1)[0]
    sql('create function machimoa_review.valid_program_failure_detail'+validator)
    sql("""set search_path=machimoa_review,public;
    alter table curation_candidates add column id uuid;
    alter table processing_jobs add column id uuid, add column completed_at timestamptz, add column queued_at timestamptz;
    create table review_classification_candidates(candidate_id uuid,job_id uuid,claimed_at timestamptz);
    create table program_candidate_inputs(like review_classification_candidates);
    create table seoul_ai_candidate_reviews(candidate_id uuid,review jsonb);
    create table seoul_ai_no_retry_attempts(job_id uuid,claimed_at timestamptz,revision_hash text,input_context jsonb,
      closed_at timestamptz,failure_detail jsonb);""")
    sql(next(M.glob('*_ai_batch_quality_recovery.sql')).read_text(encoding='utf-8'))
    def uid(n):return f'21000000-0000-4000-8000-{n:012d}'
    ids=[]
    for i in range(11):
        job,item,candidate=uid(i),uid(100+i),uid(200+i)
        ids.append(job)
        status='failed' if i in (0,3,5) else 'queued' if i>8 else 'completed'
        when=f"'2026-12-08 01:{30+i}:00+00'" if i<9 else 'null'
        sql(f"""set search_path=machimoa_review,public;
        insert into source_items values('{item}','seoul_culture_portal','{i}','r','{{"title":"fixture {i}"}}');
        insert into processing_jobs values('{item}','r','ai_enrichment','{status}','{job}',{when},'2026-12-07');""")
        if status=='completed':
            sql(f"""set search_path=machimoa_review,public;
            insert into curation_candidates(id) values('{candidate}');
            insert into fixture(id,candidate) values('{candidate}','{{"version":"v","revision":"r","status":"pending","content":{{}}}}');
            insert into review_classification_candidates values('{candidate}','{job}',{when});
            insert into seoul_ai_no_retry_attempts values('{job}',{when},'r','{{"facts":{{}}}}',{when},null);
            select public.assistance_quality_claim('{candidate}','{uid(400+i)}','r','{{}}');""")
            if i!=8:assert sql(f"select public.assistance_finish('quality','{candidate}','v','{uid(400+i)}','[]')")=='t'
    def make_open(n):
        sql(f"""set search_path=machimoa_review,public;
        insert into curation_candidates(id) values('{uid(n)}');
        insert into fixture(id,candidate) values('{uid(n)}','{{"version":"v","revision":"r","status":"pending","content":{{}}}}');
        insert into review_classification_candidates values('{uid(n)}','{uid(n+4000)}','2026-12-08 01:38:00+00');
        insert into seoul_ai_no_retry_attempts values('{uid(n+4000)}','2026-12-08 01:38:00+00','r','{{}}',now(),null);
        select public.assistance_quality_claim('{uid(n)}','{uid(n+1000)}','r','{{}}');""")
    for n in (700,701,702):make_open(n)
    sql(next(M.glob('*_schedule_excerpt_quality_reconciliation.sql')).read_text(encoding='utf-8'))
    def attest(n):
        return sql(f"select machimoa_review.confirm_stopped_quality_run('{uid(n)}','v','{uid(n+1000)}','fixture/worker-exit-001')")
    def prepare(n,run):
        return sql(f"select public.assistance_quality_prepare('{uid(n)}','v','{uid(run)}')")
    def take(run):
        return sql(f"select public.assistance_quality_take('{uid(run)}')")
    def finish(n,run):
        return sql(f"select public.assistance_finish('quality','{uid(n)}','v','{uid(run)}','[]')")
    assert prepare(700,2700)=='f' and attest(700)=='t' and attest(700)=='f'
    assert prepare(700,2700)=='t' and prepare(700,2701)=='t'
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(2) as pool:
        attempts=list(pool.map(take,(2700,2701)))
    assert sum(bool(x) for x in attempts)==1
    winner=2700+next(i for i,x in enumerate(attempts) if x)
    assert json.loads(next(x for x in attempts if x))['id']==uid(700)
    assert take(winner)=='' and prepare(700,2702)=='f' and finish(700,1700)=='f'
    assert finish(700,winner)=='t' and prepare(700,2703)=='f'
    assert sql(f"select original_run||'/'||recovered_by_run from machimoa_review.legacy_quality_recovery where item='{uid(700)}'")==uid(1700)+'/'+uid(winner)
    assert attest(701)=='t' and prepare(701,2800)=='t' and finish(701,1701)=='t' and take(2800)==''
    assert attest(702)=='t' and prepare(702,2801)=='t'
    sql(f"""update public.fixture set candidate=jsonb_set(candidate,'{{version}}','"edit"') where id='{uid(702)}'""")
    assert take(2801)==''
    make_open(703)
    assert attest(703)=='f' and prepare(703,2802)=='f'
    assert sql("select has_function_privilege('service_role','machimoa_review.confirm_stopped_quality_run(uuid,text,uuid,text)','EXECUTE')")=='f'
    print('PASS verified retirement, competing requests, lost response, stale completion, late result, edited and current ambiguous cases')
    for jobs in ('null',"array["+",".join("'"+s+"'" for s in ids)+"]::uuid[]"):
        rows=json.loads(sql(f"select public.assistance_batch_status({jobs},'{uid(100)}',1,9,2)"))
        assert [r['job'] for r in rows]==ids
        assert sum(r['candidate'] is not None for r in rows)==6
        assert sum(r['quality']=='complete' for r in rows)==5
    c=uid(208)
    def invoke(name,args):return sql('select public.assistance_quality_'+name+'('+','.join("'"+a+"'" for a in args)+')')
    assert invoke('prepare',[c,'v',uid(500)])=='f' # outstanding/legacy unknown
    assert invoke('failed',[c,'v',uid(408),'unanchored_quality_review'])=='t'
    assert invoke('prepare',[c,'v',uid(500)])=='t'
    assert invoke('prepare',[c,'v',uid(501)])=='t'
    assert json.loads(invoke('take',[uid(500)]))['id']==c
    assert invoke('take',[uid(501)])==''
    assert invoke('take',[uid(500)])==''
    sql(f"""update public.fixture set candidate=jsonb_set(candidate,'{{version}}','"edit"') where id='{c}'""")
    assert sql(f"select public.assistance_finish('quality','{c}','v','{uid(500)}','[]')")=='f'
    assert json.loads(sql(f"select public.assistance_batch_status(array['{ids[8]}']::uuid[],null,0,1,0)"))[0]['quality']=='unknown'
    assert sql("select count(*) from machimoa_review.curation_candidates")=='10'
    good='{"stage":"translation","rule":"cell_date_time","reason":"added","code":"ai_schema_error","koLabel":"공연","jaDate":"2026年6月4日"}'
    assert sql(f"select machimoa_review.valid_program_failure_detail('{good}'::jsonb)")=='t'
    assert sql(f"select machimoa_review.valid_program_failure_detail('{good.replace('공연','arbitrary raw text')}'::jsonb)")=='f'
    assert sql("select has_function_privilege('authenticated','public.assistance_quality_take(uuid)','EXECUTE')")=='f'
    quote=json.loads(good)
    quote.update(koExcerpt='개막공연',jaExcerpt='開幕公演 2026年12月7日')
    def valid(detail):
        return sql("select machimoa_review.valid_program_failure_detail('"+json.dumps(detail,ensure_ascii=False)+"'::jsonb)")
    from test_common_schedule import sample_diagnostic
    assert valid(sample_diagnostic()) == 't'
    sql(next(M.glob('*_anchored_language_excerpt.sql')).read_text(encoding='utf-8'))
    sql(next(M.glob('*_translation_excerpt_omission.sql')).read_text(encoding='utf-8'))
    sql(next(M.glob('*_translation_language_context.sql')).read_text(encoding='utf-8'))
    from test_scoped_translation_evidence import receipts
    sql(f"insert into machimoa_review.seoul_ai_no_retry_attempts values('{uid(9988)}',now(),'r','{{}}',now(),null)")
    saved_receipts = {}
    for key, detail in receipts().items():
        assert valid(detail)=='t', key
        encoded=json.dumps(detail,ensure_ascii=False)
        # The real validator guards the receipt written to this synthetic attempt.
        saved=sql(f"update machimoa_review.seoul_ai_no_retry_attempts set failure_detail='{encoded}' where job_id='{uid(9988)}' and machimoa_review.valid_program_failure_detail('{encoded}') returning failure_detail")
        saved_receipts[key] = json.loads(sql(f"select failure_detail from machimoa_review.seoul_ai_no_retry_attempts where job_id='{uid(9988)}'"))
        assert json.loads(saved)==saved_receipts[key]
        assert saved_receipts[key]==detail
    for unsafe in ('案内は홍길동です','案内は사전예약です contact@example.invalid'):
        assert valid({**receipts()['language'],'jaExcerpt':unsafe})=='f'
    assert valid({**saved_receipts['ambiguous'], 'koCandidateQuotes':['private',None]})=='f'
    assert valid({**saved_receipts['outside'], 'excerptOmission':'unknown'})=='f'
    assert valid({**saved_receipts['language'], 'excerptOmission':'protected_line'})=='f'
    assert valid({**saved_receipts['menu'], 'languageContext':'untrusted text'})=='f'
    assert valid({**saved_receipts['ambiguous'], 'languageContext':'schedule'})=='f'
    assert valid({**saved_receipts['menu'], 'location':{'field':'content_ja','line':37}})=='f'
    sql(next(M.glob('*_manual_candidate_quality.sql')).read_text(encoding='utf-8'))
    from test_manual_candidate_quality import verify_rink
    verify_rink(sql)
    sql(next(M.glob('*_candidate_quality_batch.sql')).read_text(encoding='utf-8'))
    from test_candidate_quality_batch import verify_batch
    verify_batch(sql)
    assert valid(quote)=='t'
    for unsafe in ('token-secret','010-1234-5678','공연'*33):
        assert valid({**quote,'koExcerpt':unsafe})=='f'
    import os
    if output := os.environ.get('LOCAL_TEST_RECEIPTS'):
        Path(output).write_text(json.dumps(saved_receipts), encoding='utf8')
    print('PASS exact and legacy 6/5/1, 3 failed, 2 queued; unknown, competing claims, lost response, stale edit and permissions')


if __name__=='__main__':
    meta,=json.loads(docker(['inspect',CONTAINER]))
    assert meta['HostConfig']['NetworkMode']=='none' and not meta['HostConfig']['Binds'] and not meta['HostConfig']['PortBindings']
    name='quality_fixture_'+uuid4().hex
    docker(['exec',CONTAINER,'createdb','-U','postgres',name])
    try: verify(name)
    finally: docker(['exec',CONTAINER,'dropdb','-U','postgres',name])
