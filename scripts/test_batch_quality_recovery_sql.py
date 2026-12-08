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
    assert sql("select count(*) from machimoa_review.curation_candidates")=='6'
    good='{"stage":"translation","rule":"cell_date_time","reason":"added","code":"ai_schema_error","koLabel":"공연","jaDate":"2026年6月4日"}'
    assert sql(f"select machimoa_review.valid_program_failure_detail('{good}'::jsonb)")=='t'
    assert sql(f"select machimoa_review.valid_program_failure_detail('{good.replace('공연','arbitrary raw text')}'::jsonb)")=='f'
    assert sql("select has_function_privilege('authenticated','public.assistance_quality_take(uuid)','EXECUTE')")=='f'
    print('PASS exact and legacy 6/5/1, 3 failed, 2 queued; unknown, competing claims, lost response, stale edit and permissions')


if __name__=='__main__':
    meta,=json.loads(docker(['inspect',CONTAINER]))
    assert meta['HostConfig']['NetworkMode']=='none' and not meta['HostConfig']['Binds'] and not meta['HostConfig']['PortBindings']
    name='quality_fixture_'+uuid4().hex
    docker(['exec',CONTAINER,'createdb','-U','postgres',name])
    try: verify(name)
    finally: docker(['exec',CONTAINER,'dropdb','-U','postgres',name])
