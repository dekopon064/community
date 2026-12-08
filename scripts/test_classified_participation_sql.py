"""Classified Seoul participant review on a disposable, network-isolated PostgreSQL schema."""
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

from ingest.connectors.seoul_reservation import normalize_seoul_item
from ingest.program_db import program_rpc_item
from test_initial_classification_queue import BASE
from test_seoul_culture_external_links_sql import CONTAINER, docker, literal, ACTOR
from test_seoul_reservation import row

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / 'supabase/migrations'
TITLE = '12월 전통공예체험 : 자개 소품 만들기 원데이클래스'
BODY = '신청 당일 체험비를 입금해주세요. 수강생분의 시간에 맞춰 재료를 준비합니다. 체험판에 부착된 자개로 당일 작품을 완성합니다.'


def verify(db):
    def sql(q):
        return docker(['exec', '-i', CONTAINER, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db], q)

    def rpc(name, *args):
        return json.loads(sql('begin;set local role service_role;select to_jsonb(public.' + name +
                              '(' + ','.join(map(literal, args)) + '));commit;'))

    schema = docker(['exec', CONTAINER, 'pg_dump', '-U', 'postgres', '-d', BASE,
                     '--schema-only', '--schema=public', '--schema=machimoa_review'])
    sql(schema.replace('CREATE SCHEMA public;', '-- existing public'))
    for prefix in ['20261012153524','20261104004126','20261104031651','20261117071728','20261117102024',
                   '20261117114500','20261117114501','20261124002500','20261124150000','20261125073000']:
        sql(next(MIGRATIONS.glob(prefix + '_*')).read_text(encoding='utf8'))
    sql("""insert into machimoa_review.ingest_sources(source_id,provider,source_kind,connector_type,enabled,permission_status,legacy_curation_source)
           values('seoul_reservation','fixture','content','rest',true,'approved_noncommercial','seoul_reservation');
           insert into machimoa_review.source_sync_state(source_id) values('seoul_reservation');""")
    run = sql("select run_id from public.start_ingest_run('seoul_reservation',3600)")

    def seed(title=TITLE, body=BODY, conflict=None, key=None):
        packet = program_rpc_item(normalize_seoul_item(row(sid=key or 'SYNTH_' + uuid4().hex,
            SVCNM=title, USETGTINFO='성인, 어린이, 청소년', DTLCONT='<p>'+body+'</p>',
            RCPTENDDT='2099-12-31 00:00:00.0', SVCOPNENDDT='2099-12-31 18:00:00.0', AREANM='송파구')))
        facts = packet['program_facts']
        facts.update(content_kind='unknown', application_actor='individual', delivery_mode='unknown', conflicts=[], missing=[])
        if conflict:
            facts['conflicts']=[conflict]
        # The source's original topic was unresolved. Its confirmed value lives
        # in the later classification, exactly the historical path under test.
        if 'filterFacts' in packet:
            packet['filterFacts']['data']['topic']={'status':'unknown','value':None}
            packet['filterFacts']['evidence'].pop('topic',None)
        saved, = rpc('observe_seoul_program_new_only', run, [packet], None)
        sid = saved['id']
        d = rpc('admin_review_classification_detail', sid)
        draft = d['drafts']['program']
        known = lambda val: {'status':'known','value':val}
        draft['facts'].update(delivery='offline',deadlineKind='fixed',deadlineOn='2099-12-31')
        draft['filters'].update(delivery=known('onsite'),topic=known('culture_experience'),audience=known('other'),
            location=known({'scope':'specific','venues':[{'province':'11','district':'송파구','facility':'','address':''}]}))
        draft['filters'].setdefault('foreignerProgram',{'status':'unknown','value':None})
        classification=rpc('admin_review_reclassify',sid,d['revision'],d['version'],0,draft['facts'],draft['filters'],'기존 분류 입력',ACTOR)
        return rpc('admin_program_detail', sid), classification

    def count(sid):
        return int(sql("select count(*) from machimoa_review.processing_jobs where source_item_id="+literal(sid)+
                       " and processing_stage='ai_enrichment' and status='queued'"))

    def save(d, decision):
        return rpc('admin_save_classified_participation',d['id'],d['revision'],d['version'],ACTOR,decision)

    def reject(d, decision):
        try:
            save(d, decision)
        except RuntimeError as exc:
            assert 'conflict' in str(exc) or 'not_confirmed' in str(exc), exc
        else:
            raise AssertionError('unexpected successful write')

    before, classification = seed(key='S261129165636998335')
    assert before['result']['reasons']==['program_purpose_unconfirmed'], before['result']
    assert classification['active'] and classification['reasons']==[] and not classification['ready']
    assert count(before['id'])==0
    print('PASS before: classified, one source blocker, no queued job',flush=True)
    sql(next(MIGRATIONS.glob('*_seoul_classified_participation.sql')).read_text(encoding='utf8'))
    d=rpc('admin_program_detail',before['id'])
    assert d['participationReview']=='supported' and d['version']==before['version'] and count(d['id'])==0, d['participationReview']
    def concurrent_save(_):
        try:
            return save(d,'evidence')
        except RuntimeError as exc:
            assert 'conflict' in str(exc), exc
    with ThreadPoolExecutor(2) as pool:
        attempts=list(pool.map(concurrent_save,range(2)))
    after,=[result for result in attempts if result]
    assert count(d['id'])==1 and after['aiStatus']=='queued' and after['status']=='resolved', after['result']
    assert after['facts']=={**before['facts'],'content_kind':'program'}
    current=rpc('admin_review_classification_detail',d['id'])
    assert all(classification[k]==current[k] for k in ('classificationVersion','facts','filters','note'))
    assert rpc('admin_program_detail',d['id'])['version']==after['version']
    reject(d,'evidence')
    print('PASS read-only preview, concurrent save, lost response, preserved values, one job',flush=True)
    provider,_=seed('체험 수업 강사 모집', BODY)
    assert provider['participationReview']=='provider_review'
    reject(provider,'participant')
    agency,_=seed('축제 체험 운영기관 공모', BODY)
    assert agency['participationReview']=='provider_review'
    reject(agency,'evidence')
    ambiguous,amb_class=seed('공예 교실', '공예 교실 운영 계획입니다. 접수 대상은 별도 안내를 확인해 주세요.')
    assert ambiguous['participationReview']=='review'
    reject(ambiguous,'evidence')
    assert count(ambiguous['id'])==count(provider['id'])==0
    amb_after=save(ambiguous,'participant')
    assert amb_after['aiStatus']=='queued'
    teacher_led,_=seed('전문 강사와 함께하는 수강생 모집', BODY)
    assert teacher_led['participationReview']=='supported'
    vague,_=seed('공예 교실', '누구나 신청 가능합니다. 연중 공예 수업 운영 계획을 안내합니다.')
    assert vague['participationReview']=='review'
    conflict,_=seed(conflict='target_conflict')
    assert conflict['participationReview']=='review'
    reject(conflict,'evidence')
    held,held_class=seed(conflict='date_weekday_conflict')
    assert held['participationReview']=='supported'
    remaining=save(held,'evidence')
    assert remaining['status']=='open' and 'date_weekday_conflict' in remaining['result']['reasons']
    assert 'program_purpose_unconfirmed' not in remaining['result']['reasons'] and count(held['id'])==0
    stale,_=seed()
    sql("update machimoa_review.source_items set revision_hash=repeat('a',64) where id="+literal(stale['id']))
    reject(stale,'evidence')
    assert count(stale['id'])==0
    assert sql("select bool_or(has_function_privilege(r,'public.admin_save_classified_participation(uuid,text,text,uuid,text)','execute')) from unnest(array['anon','authenticated']) r")=='f'
    assert sql("select count(*) from machimoa_review.processing_jobs where processing_stage='ai_enrichment' and claimed_at is not null")=='0'
    print('PASS provider, ambiguous and manual, actor conflict, other blocker and changed revision',flush=True)
    out=ROOT/'.next/cache/classified-participation.json'
    out.parent.mkdir(parents=True,exist_ok=True)
    out.write_text(json.dumps(dict(before=before,supported=d,classification=classification,after=after,
                                  ambiguous=ambiguous,ambClass=amb_class,ambAfter=amb_after,provider=provider,held=held,heldClass=held_class,remaining=remaining),ensure_ascii=False),encoding='utf8')


if __name__=='__main__':
    meta,=json.loads(docker(['inspect',CONTAINER]))
    assert meta['State']['Running'] and meta['HostConfig']['NetworkMode']=='none'
    assert not meta['HostConfig']['Binds'] and not meta['HostConfig']['PortBindings']
    assert meta['Config']['Labels']['machimoa.purpose']=='saved-count-sql-validation'
    assert json.loads(docker(['context','inspect']))[0]['Endpoints']['docker']['Host']=='npipe:////./pipe/dockerDesktopLinuxEngine'
    name='participation_fixture_'+uuid4().hex
    docker(['exec',CONTAINER,'createdb','-U','postgres',name])
    try:
        verify(name)
    finally:
        docker(['exec',CONTAINER,'dropdb','-U','postgres',name])
