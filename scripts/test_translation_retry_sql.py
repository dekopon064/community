"""Isolated, network-none PostgreSQL and actual PC worker, with synthetic festival rows only."""
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

from test_seoul_culture_external_links_sql import CONTAINER, docker, literal
from ingest.pc_worker_existing import ExistingWorkers
from ingest.program_ai import ProgramAIAdapter

MIGRATIONS = Path(__file__).resolve().parents[1] / 'supabase/migrations'


def verify(sql,interrupt=False):
    for name in ('ai_batch_quality_recovery','schedule_excerpt_quality_reconciliation','manual_translation_retry','manual_candidate_quality'):
        sql(next(MIGRATIONS.glob('*_'+name+'.sql')).read_text(encoding='utf8'))

    def invoke(name, params):
        args=','.join(k+'=>'+literal(v) for k,v in params.items())
        raw=sql('begin;set local role service_role;select to_jsonb(public.'+name+'('+args+'));commit;')
        return json.loads(raw) if raw else None

    def list_rows():
        return invoke('translation_retry_list',{})

    def prepare(rows):
        run=str(uuid4())
        params={'p_run':run,'p_items':[{'job':r['jobId'],'attempt':r['attempt']} for r in rows]}
        assert invoke('translation_retry_prepare',params)
        assert invoke('translation_retry_prepare',params)
        return run

    # Each baseline item already passed the real classification review and is queued.
    jobs=json.loads(sql("""select jsonb_agg(jsonb_build_object('job',j.id,'id',s.id,'rev',s.revision_hash,
      'version',c.classification_version) order by j.id) from machimoa_review.processing_jobs j
      join machimoa_review.source_items s on s.id=j.source_item_id
      join machimoa_review.review_classifications c on c.source_item_id=s.id and c.revision_hash=s.revision_hash
      where j.processing_stage='ai_enrichment' and j.status='queued'"""))
    assert len(jobs)>=3
    sql("update machimoa_review.processing_jobs set status='cancelled' where processing_stage='ai_enrichment' and status='queued' and id not in ("+
        ','.join(literal(j['job']) for j in jobs[:3])+')')
    detail=dict(stage='japanese_validation',code='ai_schema_error',rule='clock',reason='mismatch')
    for j in jobs[:3]:
        ctx=invoke('claim_queued_classification_no_retry',dict(p_job_id=j['job'],p_id=j['id'],p_revision=j['rev'],
            p_classification_version=j['version'],p_worker_id='synthetic-initial',p_lease_seconds=300))
        assert invoke('fail_portal_ai_no_retry',dict(p_job_id=j['job'],p_revision=j['rev'],p_claimed_at=ctx['claimedAt'],
            p_lease_until=ctx['leaseUntil'],p_worker_id=ctx['workerId'],p_attempt=ctx['failurePolicy']['attempt'],
            p_error_code='ai_schema_error',p_failure_detail=detail))=='failed'
    rows=[r for r in list_rows() if r['reason']=='ready']
    check=sql("begin;update machimoa_review.seoul_ai_no_retry_attempts set failure_detail="+
        literal({**detail,'stage':'translation','rule':'unknown','reason':'unknown'})+" where attempt="+literal(rows[0]['attempt'])+
        ";select machimoa_review.translation_retry_item("+literal(rows[0]['jobId'])+")->>'reason';rollback;")
    assert check=='scope_unknown'
    assert len(rows)==3,[(r['title'],r['reason']) for r in list_rows()]
    assert sql("select count(*) from machimoa_review.processing_jobs where processing_stage='ai_enrichment' and status='queued'")=='0'
    print('PASS 0 ordinary / 3 manually eligible, old receipts intact',flush=True)
    class Pro:
        def __init__(self):self.calls=[];self.mode='success'
        def summarize_program_ko(self,body,url,*,title):
            self.calls.append('summary')
            return '[한 줄 요약]\n축제를 안내합니다.\n[주요 내용]\n축제가 열립니다.','success','fake-model'
        def translate_ja(self,title,ko):
            self.calls.append('translation')
            if self.mode=='bad':
                from ingest.ai_errors import ValidationError
                raise ValidationError('clock','mismatch')
            if self.mode=='quota':
                from ingest.ai_errors import AiJobError
                raise AiJobError('ai_http_429')
            ja=ko
            for a,b in [('한 줄 요약','要約'),('일정 안내','日程案内'),('주요 내용','主な内容'),('축제를 안내합니다.','祭りをご案内します。'),
              ('축제가 열립니다.','祭りが開かれます。'),('전체 행사 시간','イベント全体の時間'),('개최 기간','開催期間'),('활동별 일정','個別の回'),
              ('진행 방식','実施形式'),('오프라인','会場'),('매일','毎日'),('부터','から'),('까지','まで'),('점등식','点灯式'),('경관조성','景観照明'),('행사','行事')]:
                ja=ja.replace(a,b)
            from ingest.region_ja_glossary import regions_in_text
            translated_title=' '.join(x.ja for x in regions_in_text(title))+' フェスティバル'
            return translated_title,ja,'success','fake-model'
        def review_advice(self,stage,data):
            self.calls.append('quality')
            return {'rows':[]} if self.mode!='quality' else {'rows':'invalid'}
        def close(self):pass
    pro=Pro()
    adapter=ProgramAIAdapter(invoke)
    adapter.quality_provider=lambda:pro
    worker=ExistingWorkers('local',ai_context=lambda:(adapter,pro,lambda:None))
    status=lambda run:invoke('translation_retry_status',{'p_run':run})
    if interrupt:
        # Simulate a source version change after the operator freezes the request.
        from hashlib import sha256
        cold=prepare(rows[:1])
        sql("update machimoa_review.source_items set revision_hash="+literal(sha256(b'new synthetic source').hexdigest())+" where id="+literal(rows[0]['sourceItemId']))
        worker.translation_retry(cold)
        assert status(cold)[0]['reason']=='source_changed' and pro.calls==[]
        # Loss of the claim response leaves an actual outstanding claim. No model call
        # is safe, including when a different tab sends a previously prepared request.
        pending=prepare(rows[1:])
        competing=prepare(rows[1:2])
        def lose_reply(name,args):
            result=invoke(name,args)
            if name=='translation_retry_claim':raise TimeoutError('synthetic lost claim response')
            return result
        uncertain=ExistingWorkers('local',ai_context=lambda:(ProgramAIAdapter(lose_reply),pro,lambda:None))
        result=uncertain.translation_retry(pending)
        assert result['state']=='unknown' and result['counts']['unprocessed']==1 and not pro.calls,result
        assert status(pending)[0]['state']=='running' and status(pending)[1]['state']=='unprocessed'
        worker.translation_retry(competing)
        assert status(competing)[0]['reason']=='active' and not pro.calls
        print('PASS stale source, lost claim reply, competing request and remaining work all made zero model calls',flush=True)
        native_claims(sql)
        return
    run=prepare(rows[:1]); duplicate=prepare(rows[:1])
    with ThreadPoolExecutor(2) as pool:
        outcomes=list(pool.map(worker.translation_retry,[run,duplicate]))
    results=[status(r)[0] for r in [run,duplicate]]
    assert sorted(r['state'] for r in results)==['completed','skipped'],(outcomes,results,pro.calls)
    assert pro.calls==['summary','translation'],pro.calls
    assert worker.translation_retry(run)['state']=='stopped'
    assert sum(bool(r['candidate']) for r in results)==1
    remaining=[r for r in list_rows() if r['reason']=='ready']
    assert len(remaining)==2
    print('PASS two concurrent tabs, one model pair, one candidate, request replay zero',flush=True)
    pro.calls.clear();pro.mode='bad'
    run=prepare(remaining)
    result=worker.translation_retry(run)
    assert [r['state'] for r in status(run)]==['failed','failed'],(result,status(run))
    assert pro.calls==['summary','translation']*2
    assert sql('select count(*) from machimoa_review.seoul_ai_no_retry_attempts where closed_at is not null')=='5'
    print('PASS selected two; two terminal receipts; original three retained',flush=True)
    ready=[r for r in list_rows() if r['reason']=='ready']
    stale=prepare(ready)
    sql("update machimoa_review.review_classifications set classification_version=classification_version+1 where source_item_id="+literal(ready[0]['sourceItemId']))
    pro.calls.clear();pro.mode='quality'
    worker.translation_retry(stale)
    report=status(stale)
    assert [r['state'] for r in report]==['skipped','completed'],report
    assert report[0]['reason']=='facts_changed' and pro.calls.count('translation')==1
    assert len([r for r in list_rows() if r['reason']=='candidate'])==2
    assert pro.calls==['summary','translation']
    cid=report[1]['candidate']
    detail=invoke('admin_review_detail',dict(p_kind='candidates',p_id=cid))
    version=detail['version']
    request=str(uuid4())
    assert invoke('assistance_quality_prepare',dict(p_id=cid,p_version=version,p_run=request))
    worker._program_db=lambda:adapter
    worker._plan_provider=lambda:pro
    assert worker.quality_retry(request)['code']=='quality_item'
    assert pro.calls==['summary','translation','quality']
    assert invoke('admin_review_detail',dict(p_kind='candidates',p_id=cid))['content']==detail['content']
    assert sql("select quality_failure is not null and result is null from machimoa_review.review_assistance where kind='quality' and item="+literal(report[1]['candidate']))=='t'
    print('PASS changed fact skipped without calls; quality failure retained saved candidate',flush=True)

    # Restore the synthetic version only inside this disposable database for the next scenario.
    sql("update machimoa_review.review_classifications set classification_version=classification_version-1 where source_item_id="+literal(ready[0]['sourceItemId']))
    retryable=[r for r in list_rows() if r['reason']=='ready']
    # A competing selection of the just-completed job must resolve to its saved candidate.
    race=prepare([ready[1]])
    worker.translation_retry(race)
    assert status(race)[0]['reason']=='candidate'
    # Select the eligible row, then the stale-but-formally-recorded second row.
    pro.mode='quota';pro.calls.clear()
    run=prepare(retryable+[ready[1]])
    result=worker.translation_retry(run)
    assert result['state']=='stopped' and result['counts']['unprocessed']==1,(result,status(run))
    assert pro.calls==['summary','translation'] and status(run)[1]['state']=='unprocessed'
    print('PASS saved candidate skipped; provider quota stopped remaining selection, no extra model call',flush=True)


def native_claims(sql):
    from test_myseoul_db import fixtures
    from test_seoul_reservation import row
    from test_seoul_program_purpose_sql import GARDEN
    from ingest.program_db import program_rpc_item
    from ingest.connectors.seoul_reservation import normalize_seoul_item
    def rpc(name,*args):
        raw=sql("set role service_role;select to_jsonb(public."+name+"("+','.join(map(literal,args))+"))")
        return json.loads(raw) if raw else None
    actor=str(uuid4())
    def known(value):return {'status':'known','value':value}
    filters={'topic':known('culture_experience'),'delivery':known('onsite'),'audience':known('other'),
             'location':known({'scope':'specific','venues':[{'province':'11','district':'종로구','facility':'','address':''}]})}
    for source in ('myseoul_program','seoul_reservation'):
        seoul=source=='seoul_reservation'
        sql("insert into machimoa_review.ingest_sources(source_id,provider,source_kind,connector_type,enabled,permission_status,legacy_curation_source) values("+
            literal(source)+",'fixture','content','rest',true,'approved_noncommercial',"+literal(source)+") on conflict(source_id) do update set enabled=true,permission_status='approved_noncommercial';"+
            "insert into machimoa_review.source_sync_state(source_id) values("+literal(source)+") on conflict do nothing")
        run=sql("select run_id from public.start_ingest_run("+literal(source)+",3600)")
        if seoul:
            packet=program_rpc_item(normalize_seoul_item(row(sid='SYNTH_'+uuid4().hex,SVCNM='합성 정원 해설',USETGTINFO='성인',
                RCPTENDDT='2099-10-30 17:00:00.0',SVCOPNENDDT='2099-11-03 11:30:00.0',DTLCONT=GARDEN)))
            packet['program_facts']['content_kind']='program'
        else:packet=fixtures()['fixtures'][0]['item']
        sid=rpc('observe_seoul_program_new_only' if seoul else 'observe_myseoul_program',run,[packet],None)[0]['id']
        detail='admin_program_detail' if seoul else 'admin_myseoul_program_detail'
        d=rpc(detail,sid);rev=d['revision']
        rpc('admin_content_filter_save',sid,rev,d['version'],d['filterInfo']['filterVersion'],filters,actor)
        d=rpc(detail,sid)
        if d.get('activityReview',{}).get('pending'):
            if seoul:rpc('admin_program_activity_confirm',sid,rev,d['version'],d['factsVersion'],d['filterInfo']['filterVersion'],
                         {k:filters[k] for k in ('delivery','location')},'',actor)
            else:rpc('admin_myseoul_activity_confirm',sid,rev,d['version'],d['filterInfo']['filterVersion'],{'location':filters['location']},{},actor)
        claims=rpc('claim_'+('seoul_program' if seoul else 'myseoul_program')+'_ai_no_retry',sid,rev,'native-fixture',300)
        assert len(claims)==1,(source,rpc(detail,sid)['result'])
        c,=claims
        args=[c['jobId'],rev,c['claimedAt'],c['leaseUntil'],c['workerId'],c['failurePolicy']['attempt'],'ai_schema_error']
        diagnostic={'rule':'clock','reason':'mismatch'}
        if seoul:rpc('fail_seoul_ai_with_draft',*args,{'ko':'합성 비공개 본문'},'japanese_validation',diagnostic)
        else:rpc('fail_myseoul_ai_no_retry',*args,{**diagnostic,'stage':'translation','code':'ai_schema_error'})
        r=next(r for r in rpc('translation_retry_list') if r['jobId']==c['jobId'])
        assert r['reason']=='ready' and r['detail']['rule']=='clock' and '합성 비공개 본문' not in str(r),r
        manual=str(uuid4())
        assert rpc('translation_retry_prepare',manual,[{'job':c['jobId'],'attempt':r['attempt']}])
        assert len(rpc('translation_retry_start',manual))==1
        claim,=rpc('translation_retry_claim',manual,c['jobId'],'native-retry',300)
        assert claim['jobId']==c['jobId'] and claim['claimedAt']!=c['claimedAt']
        assert rpc('translation_retry_claim',manual,c['jobId'],'duplicate',300)==[]
        print('PASS '+source+' native terminal evidence, safe excerpts and one fresh claim',flush=True)


if __name__=='__main__':
    meta,=json.loads(docker(['inspect',CONTAINER]))
    assert meta['HostConfig']['NetworkMode']=='none' and not meta['HostConfig']['PortBindings'] and not meta['HostConfig']['Binds']
    assert meta['Config']['Labels']['machimoa.purpose']=='saved-count-sql-validation'
    # Clone a synthetic DB produced by test_portal_festival_candidates, never the linked project.
    baseline=docker(['exec',CONTAINER,'psql','-XAt','-U','postgres','-c',
                     "select datname from pg_database where datname ~ '^portal_candidate_fixture_[a-f0-9]{12}$' order by oid desc limit 1"])
    if not baseline:raise RuntimeError('Run the isolated test_portal_festival_candidates fixture first.')
    for interrupt in (False,True):
        db='manual_retry_fixture_'+uuid4().hex[:12]
        docker(['exec',CONTAINER,'createdb','-U','postgres','-T',baseline,db])
        def sql(statement):
            return docker(['exec','-i',CONTAINER,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',db],statement)
        try:verify(sql,interrupt)
        finally:docker(['exec',CONTAINER,'dropdb','-U','postgres',db])
