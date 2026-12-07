"""Reviewed festival -> queue -> private candidate -> operator publication, isolated local PostgreSQL."""
import json
import subprocess
import socket
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from test_culture_portal import html, URL, assess
from test_initial_classification_queue import BASE
from ingest.connectors.seoul_culture_portal import parse_detail
from test_seoul_culture_external_links_sql import CONTAINER, docker, literal
from ingest.pc_worker_existing import ExistingWorkers
from ingest.program_ai import ProgramAIAdapter

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / 'supabase/migrations'
ACTOR = str(uuid4())


def main():
    meta = json.loads(docker(['inspect', CONTAINER]))[0]
    assert meta['HostConfig']['NetworkMode'] == 'none' and meta['State']['Running']
    assert not meta['HostConfig']['Binds'] and not meta['HostConfig']['PortBindings']
    assert meta['Config']['Labels']['machimoa.purpose'] == 'saved-count-sql-validation'
    assert json.loads(docker(['context','inspect']))[0]['Endpoints']['docker']['Host']=='npipe:////./pipe/dockerDesktopLinuxEngine'
    # Historical isolated schema shared with the existing initial-classification queue regression.
    db = 'portal_candidate_fixture_' + uuid4().hex[:12]
    schema = docker(['exec', CONTAINER,'pg_dump','-U','postgres','-d',BASE,
                     '--schema-only','--schema=public','--schema=machimoa_review'])
    docker(['exec',CONTAINER,'createdb','-U','postgres',db])

    def sql(q):
        return docker(['exec','-i',CONTAINER,'psql','-XqAt','-U','postgres','-d',db,'-v','ON_ERROR_STOP=1'],q)

    def rpc(name,*args):
        return json.loads(sql('begin;set local role service_role;select to_jsonb(public.' + name +
                              '(' + ','.join(map(literal,args)) + '));commit;'))

    def rejected(fn,reason):
        try:
            fn()
        except RuntimeError as e:
            assert reason in str(e), str(e)
        else:
            raise AssertionError('Expected ' + reason)

    sql(schema.replace('CREATE SCHEMA public;', '-- existing public'))
    for prefix in ['20261012153524','20261104004126','20261104031651','20261117102024','20261117114500','20261117114501',
                   '20261124150000','20261125032553','20261125073000','20261125073001','20261126060135','20261126142306','20261127045726','20261130074830','20261201101700','20261202115533']:
        sql(next(MIGRATIONS.glob(prefix+'_*')).read_text(encoding='utf8'))
    sql("update machimoa_review.ingest_sources set enabled=true where source_id='seoul_culture_portal'")
    run = sql("select run_id from public.start_ingest_run('seoul_culture_portal',3600)")
    page = html(hours='15:00~19:30',alt='전체 행사 15:00~19:30 탱고 체험 15:30~17:30 본 공연 18:00~19:30').replace('2026-11-14 ~ 2026-11-15','2026-12-05 ~ 2026-12-05')
    page=page.replace('서울 구로구 잔디광장','용산아트홀').replace('합성 문화 행사 160138','[용산문화재단] 2026 문화교류 페스티벌 [안녕(Hola)!, 아르헨티나]')
    event = parse_detail(page,URL.replace('160138','160276'))
    review=assess(event)
    # The first collection recorded additional poster times as a conflict.
    review['issues'].append(dict(code='portal_information_conflict',field='hours',
        evidence=['15:00~19:30',next(e['value'] for e in event['evidence'] if e['origin']=='image_alt_unverified')]))
    review['reasons'].append('portal_information_conflict')
    sid = rpc('observe_culture_portal_event',run,event,review)['sourceItemId']
    detail = lambda:rpc('admin_review_classification_detail',sid)
    first=detail()
    draft=first['drafts']['event']
    facts,filters=draft['facts'],draft['filters']
    facts.update(delivery='offline',eventStart='2026-12-05',eventEnd='2026-12-05')
    known=lambda v:{'status':'known','value':v}
    filters.update(topic=known('festival_exchange'),
        location=known({'scope':'specific','venues':[{'province':'11','district':None,'facility':'','address':''}]}))
    day={'value':'2026-12-05','precision':'day'}
    filters['schedule']=known({'kind':'continuous','occurrences':[{'start':day,'end':day}],'recurrence':None})
    filters.setdefault('foreignerProgram',{'status':'not_applicable','value':None})
    saved=rpc('admin_review_reclassify',sid,first['revision'],first['version'],0,facts,filters,'기존 입력',ACTOR)
    assert saved['classificationVersion']==1 and not saved['ready']
    sql(next(MIGRATIONS.glob('20261204090000_*')).read_text(encoding='utf8'))
    saved=detail()
    rev=saved['revision']
    def confirm(d):
        return rpc('admin_save_portal_fact_values',sid,rev,d['version'],1,{'portal_information_conflict:hours':'본 공연 18:00~19:30'},'15:00~19:30',
                   '탱고 체험 15:30~17:30\n본 공연 18:00~19:30',True,ACTOR)
    sql(next(MIGRATIONS.glob('*_portal_fact_review_progress.sql')).read_text(encoding='utf8'))
    sql(next(MIGRATIONS.glob('*_portal_scoped_festival_hours.sql')).read_text(encoding='utf8'))
    sql(next(MIGRATIONS.glob('*_portal_candidate_session_notices.sql')).read_text(encoding='utf8'))
    blocked=detail()
    rejected(lambda:rpc('admin_save_portal_fact_values',sid,rev,blocked['version'],1,{},'','',False,ACTOR),'portal_permission_required')
    rejected(lambda:confirm(saved),'portal_permission_required')
    sql("update machimoa_review.ingest_sources set permission_status='approved_noncommercial' where source_id='seoul_culture_portal'")
    before=detail()
    assert rpc('admin_review_ai_queue',0,25,'{}')['items']==[]
    native=rpc('admin_review_detail','facts',sid)
    rejected(lambda:rpc('admin_confirm_portal_festival',sid,rev,before['version'],1,[],'','',ACTOR),'festival_review_incomplete')
    previous=before
    values={'portal_information_conflict:hours':'본 공연 18:00~19:30'}
    def save_progress():
        return rpc('admin_save_portal_fact_values',sid,rev,previous['version'],1,values,'15:00~19:30','',False,ACTOR)
    before=save_progress()
    assert before['portalProgress']=={'values':values,'overall':'15:00~19:30','sessions':''}
    assert before==detail() and not before['ready'] and previous['version']!=before['version']
    rejected(save_progress,'classification_conflict')
    rejected(lambda:confirm(previous),'classification_conflict')
    assert rpc('admin_review_ai_queue',0,25,'{}')['items']==[]
    assert sid in [r['id'] for r in rpc('admin_review_list','facts',0,25)]
    def race(_):
        try:return confirm(before)
        except RuntimeError as e:
            assert 'classification_conflict' in str(e);return None
    with ThreadPoolExecutor(max_workers=2) as pool:
        results=list(pool.map(race,range(2)))
    ready,=[r for r in results if r is not None]
    assert len(results)==2 and detail()==ready
    assert ready['ready'] and ready['classificationVersion']==1 and ready['facts']==saved['facts'] and ready['filters']==saved['filters']
    rejected(lambda:confirm(before),'classification_conflict')
    assert ready['portalProgress']['sessions']=='탱고 체험 15:30~17:30\n본 공연 18:00~19:30'
    rows=rpc('admin_review_ai_queue',0,25,'{}')['items']
    assert len(rows)==1 and rows[0]['sourceItemId']==sid and rows[0]['classificationVersion']==1
    assert sid not in [r['id'] for r in rpc('admin_review_list','facts',0,25)]
    queue_review=rpc('admin_ai_queue_review_detail',rows[0]['jobId'])
    # A fresh read of the queued version cannot schedule it again. Check the
    # claimed state in a rollback-only transaction without invoking a worker.
    scheduled_args=','.join(map(literal,[sid,rev,ready['version'],1,{},'15:00~19:30','',True,ACTOR]))
    repeat='select public.admin_save_portal_fact_values('+scheduled_args+')'
    rejected(lambda:sql(repeat),'classification_conflict')
    claim_args=','.join(map(literal,[rows[0]['jobId'],sid,rev,1,'local-claim-guard',300]))
    rejected(lambda:sql('begin;select public.claim_queued_classification_no_retry('+claim_args+');'+repeat+';rollback;'),'classification_conflict')
    assert rpc('admin_review_ai_queue',0,25,'{}')['items'][0]['jobId']==rows[0]['jobId']

    assert queue_review['review']['source']['name']=='seoul_culture_portal'
    # A fact edit before the first claim must retain the same job identity;
    # rolling back this scenario leaves the legacy v1 sample for generation.
    edited_note_args=','.join(map(literal,[sid,rev,ready['version'],1,facts,filters,'입력 재확인',ACTOR]))
    second=sql("begin;select public.admin_review_reclassify("+edited_note_args+");"
        +"select public.admin_confirm_portal_festival("+literal(sid)+","+literal(rev)+",d->>'version',2,d->'sourceReasons','15:00~19:30','',"+literal(ACTOR)+") from public.admin_review_classification_detail("+literal(sid)+") d;"
        +"select id from machimoa_review.processing_jobs where processing_stage='ai_enrichment' and status='queued';rollback;")
    assert second.splitlines()[-1]==rows[0]['jobId']
    changed=parse_detail(page.replace('5,000원','7,000원'),URL.replace('160138','160276'))
    q=','.join(map(literal,[run,changed,assess(changed)]))
    changed_result=sql("begin;select public.observe_culture_portal_event("+q+");select public.claim_queued_classification_no_retry("+','.join(map(literal,[rows[0]['jobId'],sid,rev,1,'stale-fixture',300]))+");rollback;")
    assert changed_result.splitlines()[-1]=='[]'
    for role in ['anon','authenticated']:
        assert sql("select has_function_privilege('"+role+"','public.admin_confirm_portal_festival(uuid,text,text,bigint,jsonb,text,text,uuid)','execute')")=='f'
    print('PASS permission gate, saved facts preserved, review -> queue exactly once; no AI on save',flush=True)
    browser_data=dict(before=previous,ready=ready,native=native,queued=rows[0],queueReview=queue_review)
    events=[]
    class Pro:
        def summarize_program_ko(self,body,url,*,title):
            events.append('summary')
            assert json.loads(body)['confirmedFestivalFacts']==values
            schedule=json.loads(body)['confirmedFestivalSchedule']
            assert schedule['overall']=='15:00~19:30' and '탱고 체험 15:30~17:30' in schedule['sessions']
            return '[한 줄 요약]\n문화교류 축제입니다.\n[주요 내용]\n탱고 체험과 본 공연이 열립니다.','success','fake-model'
        def translate_ja(self,title,body):
            events.append('translation')
            assert '전체 행사 시간: 15:00~19:30' in body and '활동별 일정: 탱고 체험 15:30~17:30' in body
            translation=body
            for ko,ja in [('한 줄 요약','要約'),('일정 안내','日程案内'),('주요 내용','主な内容'),('문화교류 축제입니다.','文化交流の催しです。'),
                          ('탱고 체험과 본 공연이 열립니다.','タンゴ体験と本公演があります。'),('전체 행사 시간','イベント全体の時間'),('개최 기간','開催期間'),
                          ('활동별 일정','個別の回'),('탱고 체험','タンゴ体験'),('본 공연','本公演'),('진행 방식','実施形式'),('오프라인','会場')]:
                translation=translation.replace(ko,ja)
            return '2026 文化交流フェスティバル',translation,'success','fake-model'
        def review_advice(self,stage,data):
            assert stage=='candidate_quality' and data['facts']['festivalSchedule']['overall']=='15:00~19:30'
            events.append('quality')
            return {'rows':[]}
        def close(self): pass
    def invoke(name,params):
        events.append(name)
        parts=[k+'=> '+("'{}'::uuid[]" if k=='p_watch' else literal(v)) for k,v in params.items()]
        try: res=sql('begin;set local role service_role;select to_jsonb(public.'+name+'('+','.join(parts)+'));commit;')
        except RuntimeError as e:
            print(name,str(e),flush=True)
            raise
        return json.loads(res) if res else None
    adapter=ProgramAIAdapter(invoke)
    adapter.quality_provider=Pro
    worker=ExistingWorkers('fake',ai_context=lambda:(adapter,Pro(),lambda:None))
    result=worker({'kind':'ai','limit':1,'source':'all'})
    assert result['counts'].get('completed')==1,(result,events)
    assert events.count('summary')==events.count('translation')==1
    cid=sql("select id from machimoa_review.curation_candidates where source='seoul_culture_portal' and review_status='pending'")
    assert events.count('quality')==1 and events.count('assistance_finish')==1,events
    assert cid and sql('select count(*) from public.curations')=='0'
    candidate=rpc('admin_review_detail','candidates',cid)
    assert '탱고 체험' in str(candidate) and 'タンゴ体験' in str(candidate)
    from ingest.ai_errors import ValidationError
    from ingest.translation_validation import validate_translation_fidelity
    content=candidate['content']
    swapped=content['contentJa'].replace('15:00~19:30','SWAP').replace('15:30~17:30','15:00~19:30').replace('SWAP','15:30~17:30')
    try:
        validate_translation_fidelity(content['titleKo'],content['contentKo'],content['titleJa'],swapped)
    except ValidationError: pass
    else: raise AssertionError('swapped whole-event and session times passed translation validation')
    edited=dict(content)
    edited['summaryKo']='문화교류 축제를 안내합니다.'
    rpc('admin_review_save_candidate',cid,candidate['revision'],candidate['version'],edited,ACTOR)
    candidate=rpc('admin_review_detail','candidates',cid)
    assert candidate['status']=='pending' and candidate['content']==edited
    folder=ROOT/'.next/cache'
    folder.mkdir(parents=True,exist_ok=True)
    (folder/'festival-candidate-fixture.json').write_text(json.dumps(browser_data,ensure_ascii=False),encoding='utf8')
    posted=rpc('admin_review_publish',cid,candidate['revision'],candidate['version'],ACTOR)
    assert posted['publishedId'] and sql('select count(*) from public.curations')=='1'
    assert sql("select slug from public.curations where id="+literal(posted['publishedId']))=='culture-portal-160276'
    assert rpc('claim_queued_classification_no_retry',rows[0]['jobId'],sid,rev,1,'duplicate-fixture',300)==[]
    assert sql('select count(*) from machimoa_review.curation_candidates')=='1'
    assert sql('select count(*) from machimoa_review.review_classifications')=='1'
    print('PASS existing PC AI button, bilingual private candidate, operator approval and local publication',flush=True)

    # A separate synthetic source item with the five stored reasons in the dance screenshot.
    title='2026 서울 한국춤 페스티벌'
    poster='개막공연 2026.12.7.(월) 19:00 남산국악당 공연장. 공예 체험은 사전예약 필수입니다.'
    page=html(hours='11:00~20:30',body='전통 춤 공연과 공예 체험이 열립니다. 공예 체험은 사전예약 필수입니다.',alt=poster).replace('합성 문화 행사 160138',title)
    page=page.replace('2026-11-14 ~ 2026-11-15','2026-12-07 ~ 2026-12-08').replace('서울 구로구 잔디광장','남산국악당')
    event=parse_detail(page,URL)
    review=assess(event)
    review['issues']=[
        dict(code='portal_scope_unconfirmed',field='scope',evidence=[poster]),
        dict(code='portal_booking_unknown',field='booking',evidence=[]),
        dict(code='portal_image_evidence',field='poster_text',evidence=[poster]),
        dict(code='portal_information_conflict',field='hours',evidence=['11:00~20:30',poster])]
    review['reasons']=['portal_facts_review']+[issue['code'] for issue in review['issues']]
    sid=rpc('observe_culture_portal_event',run,event,review)['sourceItemId']
    initial=detail()
    facts.update(eventStart='2026-12-07',eventEnd='2026-12-08')
    filters['schedule']['value']['occurrences']=[{'start':{'value':facts['eventStart'],'precision':'day'},'end':{'value':facts['eventEnd'],'precision':'day'}}]
    before=rpc('admin_review_reclassify',sid,initial['revision'],initial['version'],0,facts,filters,'기존 입력',ACTOR)
    native=rpc('admin_review_detail','facts',sid)
    assert native['source']['title']==title and set(review['reasons']).issubset(before['sourceReasons']), (native['source']['title'],before['sourceReasons'])
    # Even if human review and a candidate coexist, reject the save before
    # it can create a second job. Each failing transaction is rolled back.
    check_sql="select public.admin_save_portal_fact_values("+','.join(map(literal,[sid,before['revision'],before['version'],1,{},'11:00~20:30','',True,ACTOR]))+")"
    rejected(lambda:sql("begin;update machimoa_review.curation_candidates set source_item_id="+literal(event['external_key'])+" where id="+literal(cid)+";"+check_sql+";rollback;"),'classification_conflict')
    partial=rpc('admin_save_portal_fact_values',sid,before['revision'],before['version'],1,{},'11:00~20:30','',False,ACTOR)
    assert partial==detail() and not rpc('admin_review_ai_queue',0,25,'{}')['items']
    def dance_save(_):
        return rpc('admin_save_portal_fact_values',sid,partial['revision'],partial['version'],1,{},'11:00~20:30','',True,ACTOR)
    ready=dance_save(None)
    rejected(lambda:dance_save(None),'classification_conflict')
    rows=rpc('admin_review_ai_queue',0,25,'{}')['items']
    assert len(rows)==1 and rows[0]['sourceItemId']==sid and ready['facts']==before['facts']
    assert ready['filters']==before['filters'] and ready['portalProgress']==dict(values={},overall='11:00~20:30',sessions='')
    assert sid not in [r['id'] for r in rpc('admin_review_list','facts',0,25)]
    fixture=dict(before=before,partial=partial,ready=ready,native=native,queued=rows[0],queueReview=rpc('admin_ai_queue_review_detail',rows[0]['jobId']))
    (folder/'dance-festival-fixture.json').write_text(json.dumps(fixture,ensure_ascii=False),encoding='utf8')
    print('PASS dance festival: partial review 1/queue 0 -> review 0/queue 1 with empty sessions, duplicate final rejected',flush=True)

    from ingest.reclassification_ai import classification_input, protected_sections
    sample = json.loads((ROOT/'scripts/fixtures/culture_portal/magok-review.json').read_text(encoding='utf8'))
    for key, hours in [('160011','17:00~22:00'),('990011','17:00~23:00'),('990012','17:00부터 (종료 시각 생략)')]:
        page=html(key=key, category=sample['category'], hours=sample['basic'], body=sample['detail'], alt=sample['alt'])
        page=page.replace('합성 문화 행사 '+key,sample['title']).replace('2026-11-14 ~ 2026-11-15','2026-11-27 ~ 2026-12-28')
        event=parse_detail(page,URL.replace('160138',key))
        review=assess(event)
        sid=rpc('observe_culture_portal_event',run,event,review)['sourceItemId']
        initial=detail()
        facts.update(eventStart='2026-11-27',eventEnd='2026-12-28')
        filters['schedule']['value']['occurrences']=[{'start':{'value':facts['eventStart'],'precision':'day'},'end':{'value':facts['eventEnd'],'precision':'day'}}]
        before=rpc('admin_review_reclassify',sid,initial['revision'],initial['version'],0,facts,filters,'기존 입력',ACTOR)
        native=rpc('admin_review_detail','facts',sid)
        answer={'portal_information_conflict:hours_ab':'경관조성 매일 '+hours}
        def save_magok():
            return rpc('admin_save_portal_fact_values',sid,before['revision'],before['version'],1,answer,'','',True,ACTOR)
        def concurrent_save(_):
            try: return save_magok()
            except RuntimeError as error:
                assert 'classification_conflict' in str(error)
                return None
        with ThreadPoolExecutor(max_workers=2) as pool:
            ready,=[r for r in pool.map(concurrent_save,range(2)) if r]
        assert ready==detail() and ready['ready'] and ready['facts']==before['facts'] and ready['filters']==before['filters']
        assert ready['portalProgress']==dict(values=answer,overall='',sessions='')
        rejected(save_magok,'classification_conflict')
        row,=[j for j in rpc('admin_review_ai_queue',0,25,'{}')['items'] if j['sourceItemId']==sid]
        assert sid not in [r['id'] for r in rpc('admin_review_list','facts',0,25)]
        if key=='160011':
            snapshot=dict(native=native,before=before,ready=ready,queued=row,queueReview=rpc('admin_ai_queue_review_detail',row['jobId']))
            (folder/'magok-festival-fixture.json').write_text(json.dumps(snapshot,ensure_ascii=False),encoding='utf8')
        # Read the worker payload inside a rolled-back local claim. No model runs.
        args=','.join(map(literal,[row['jobId'],sid,before['revision'],1,'fixture',300]))
        context=json.loads(sql('begin;select public.claim_queued_classification_no_retry('+args+');rollback;'))
        payload=json.loads(classification_input(context))
        assert payload['confirmedFestivalFacts']==answer and payload['confirmedFestivalSchedule']=={'overall':'','sessions':''}
        translation_schedule=protected_sections(context)['[일정 안내]']
        assert '경관조성 매일 '+hours.removesuffix(' (종료 시각 생략)') in translation_schedule
        for clock in ['22:00','23:00','18:00','18:30']:
            assert (clock in translation_schedule)==(clock in hours),translation_schedule
        print('PASS Magok '+hours+': concurrent save + stale retry, one queued job, worker confirmed facts and translation schedule',flush=True)

    sample=json.loads((ROOT/'scripts/fixtures/culture_portal/dance-review.json').read_text(encoding='utf8'))
    for index,choice in enumerate([None,'생략']):
        key=['160338','990031','990032','990033'][index]
        body='남산국악당 공연장과 천우각 무대에서 한국춤 공연과 체험이 열립니다.'
        if choice: body+='\n'+sample['otherSource']
        page=html(key=key,hours=sample['overall'],body=body,alt=sample['poster'])
        page=page.replace('합성 문화 행사 '+key,'2026 서울 한국춤 페스티벌').replace('2026-11-14 ~ 2026-11-15','2026-12-07 ~ 2026-12-08')
        event=parse_detail(page,URL.replace('160138',key))
        sid=rpc('observe_culture_portal_event',run,event,assess(event))['sourceItemId']
        initial=detail()
        facts.update(eventStart='2026-12-07',eventEnd='2026-12-08')
        filters['schedule']['value']['occurrences']=[{'start':{'value':facts['eventStart'],'precision':'day'},'end':{'value':facts['eventEnd'],'precision':'day'}}]
        before=rpc('admin_review_reclassify',sid,initial['revision'],initial['version'],0,facts,filters,'기존 입력',ACTOR)
        native=rpc('admin_review_detail','facts',sid)
        decisions={}
        # Use the same extractor as the actual server before the SQL transaction.
        probe="""import {registerHooks} from 'node:module';import fs from 'node:fs';
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}});
const {festivalSessionReview}=await import('./app/lib/review/festivalSessions.ts');
const n=JSON.parse(fs.readFileSync(0,'utf8'));console.log(JSON.stringify(festivalSessionReview(n.collectionReview,n.source.body).conflicts));"""
        notices=json.loads(subprocess.run(['node','--experimental-transform-types','--input-type=module','-e',probe],cwd=ROOT,
            input=json.dumps(native).encode(),capture_output=True,check=True).stdout)
        assert len(notices)==int(bool(choice))
        sessions='2026-12-07 개막공연 19:00'
        sessions+='\n2026-12-08 춤.씬 19:00'
        def submit():
            args=[sid,before['revision'],before['version'],1,decisions,sample['overall'],sessions,True,ACTOR]
            return rpc('admin_save_portal_session_review',*args,notices) if notices else rpc('admin_save_portal_fact_values',*args)
        def attempt(_):
            try:return submit()
            except RuntimeError as error:
                assert 'classification_conflict' in str(error)
                return None
        with ThreadPoolExecutor(max_workers=2) as pool:
            ready,=[r for r in pool.map(attempt,range(2)) if r]
        rejected(submit,'classification_conflict')
        assert ready==detail() and ready['ready'] and ready['facts']==before['facts'] and ready['filters']==before['filters']
        row,=[j for j in rpc('admin_review_ai_queue',0,25,'{}')['items'] if j['sourceItemId']==sid]
        assert sid not in [r['id'] for r in rpc('admin_review_list','facts',0,25)]
        if index<2:
            snapshot=dict(native=native,before=before,ready=ready,queued=row,queueReview=rpc('admin_ai_queue_review_detail',row['jobId']))
            filename='dance-dual' if choice else 'dance-single'
            (folder/(filename+'-fixture.json')).write_text(json.dumps(snapshot,ensure_ascii=False),encoding='utf8')
        args=','.join(map(literal,[row['jobId'],sid,before['revision'],1,'fixture',300]))
        context=json.loads(sql('begin;select public.claim_queued_classification_no_retry('+args+');rollback;'))
        payload=json.loads(classification_input(context))
        assert payload['confirmedFestivalFacts']==decisions
        assert '7.(월) 19:00' in payload['sourceText'] and '2회차: 15:00~15:50' in payload['sourceText']
        if choice:
            assert '12.8.(화) 19:00' not in payload['sourceText'] and '8.(화) 17:00' not in payload['sourceText']
            assert '춤.씬 19:00' not in payload['confirmedFestivalSchedule']['sessions']
            assert '춤.씬 19:00' in ready['portalProgress']['sessions']
        else:
            assert '12.8.(화) 19:00' in payload['sourceText']
        ja_input=protected_sections(context)['[일정 안내]']
        if choice:
            expected='2026-12-08 춤.씬'+(' 시작 시각 '+choice if choice!='생략' else '')
            assert '- '+expected in ja_input.splitlines(),ja_input
            assert '춤.씬 19:00' not in ja_input
        assert '개막공연 19:00' in ja_input and sample['overall'] in ja_input
        print('PASS Dance festival SQL concurrent save, one job and reviewed schedule for '+str(choice),flush=True)
        from ingest.reclassification_ai import process_reclassified_job
        def summarize(payload,url,*,title):
            assert ('omittedSessionTimes' in json.loads(payload))==bool(choice)
            summary='춤.씬, 17:00에 공연을 소개합니다.' if choice else '춤.씬 19:00 공연을 소개합니다.'
            main='개막공연 19:00 공연이 열립니다.'+(' 춤.씬도 열립니다.' if choice else '')
            return '[한 줄 요약]\n'+summary+'\n[주요 내용]\n'+main,'success','fake-model'
        def translate(title,ko):
            assert '개막공연 19:00' in ko
            if choice: assert '춤.씬 17:00' not in ko and '춤.씬 19:00' not in ko
            ja=ko
            for a,b in [('한 줄 요약','要約'),('일정 안내','日程案内'),('주요 내용','主な内容'),('춤.씬','ダンスシーン'),('공연을 소개합니다.','公演を紹介します。'),
                        ('공연이 열립니다.','公演が開催されます。'),('개막공연','開幕公演'),('전체 행사 시간','イベント全体の時間'),('개최 기간','開催期間'),
                        ('활동별 일정','個別の回'),('진행 방식','実施形式'),('오프라인','会場')]:
                ja=ja.replace(a,b)
            if choice:
                assert '17:00' not in ko.split('[일정 안내]')[0]
                ja=ja.replace('ダンスシーン, 公演','ダンスシーン, 17時 公演')
                assert '17時' in ja
                original='開幕公演 19:00 公演が開催されます。 ダンスシーン도 열립니다.'
                assert original in ja
                ja=ja.replace(original,'開幕公演が開催されます。ダンスシーンは19時に開催されます。')
            return '2026 ソウル韓国舞踊フェスティバル',ja,'success','fake-model'
        # The clock comparison is deterministic and does not require a quality provider.
        result=process_reclassified_job(ProgramAIAdapter(invoke),source_item_id=sid,revision=before['revision'],
            classification_version=1,summarize_ko=summarize,translate_ja=translate,worker_id='local-dance',
            no_retry=True,queued_job_id=row['jobId'])
        assert result.completed==1,result
        cid=sql("select id from machimoa_review.curation_candidates where source='seoul_culture_portal' and source_item_id="+literal(key))
        candidate=rpc('admin_review_detail','candidates',cid)
        content=candidate['content']
        assert '개막공연 19:00' in content['contentKo'] and '開幕公演 19:00' in content['contentJa']
        if choice:
            assert not any('17:00' in content[k] or '17時' in content[k] for k in ['summaryKo','summaryJa','contentKo','contentJa'])
            assert 'ダンスシーンは19時' not in content['contentJa']
            assert '2026-12-07 開幕公演 19:00' in content['contentJa']
        assert rpc('admin_portal_candidate_session_notices',cid)==notices
        snapshot.update(candidate=candidate,notices=notices)
        (folder/(filename+'-fixture.json')).write_text(json.dumps(snapshot,ensure_ascii=False),encoding='utf8')
        rpc('admin_review_save_candidate',cid,candidate['revision'],candidate['version'],dict(content,summaryKo='춤 공연을 소개합니다.'),ACTOR)
        assert rpc('admin_portal_candidate_session_notices',cid)==notices
        print('PASS fake bilingual private candidate, session evidence survives edit and reopen',flush=True)



if __name__=='__main__':
    with patch.object(socket.socket,'connect',side_effect=AssertionError('network forbidden')):
        main()
