"""Thin explicit dispatch to existing collection and AI functions. Never a shell."""
from contextlib import redirect_stdout
import io
import json
import os
from types import SimpleNamespace
from uuid import uuid4

from ingest.program_failure_diagnostic import batch_failures
from ingest.pc_worker_bridge import command
from ingest.pc_worker_sources import SOURCES,collection_sources

COUNT_KEYS = frozenset({'scanned','target','existing_skipped','new_saved','review_waiting','ai_waiting',
    'failed','invalid_id_count','status_excluded','audience_excluded','request_count','requests','selected',
    'completed','unavailable_skipped','state_skipped','state_unknown','unprocessed','other_source','eligible',
    'inserted','updated','unchanged','excluded','created','skipped','total','duplicates','review','ai',
    'discovered','new','known','closed_skipped','processed','pending_remaining','carried_selected','list_pages',
    'processed_items','held','confirmed_failed','changes_recorded','ended_skipped','chunks_total','chunks_done','snapshot_read_pages'})


def outcome(value):
    if not isinstance(value,dict):raise ValueError('invalid_worker_result')
    counts={k:v for k,v in value.items() if k in COUNT_KEYS and type(v) is int and v>=0}
    if isinstance(value.get('summary'),dict):
        counts.update({k:v for k,v in value['summary'].items() if k in COUNT_KEYS and type(v) is int and v>=0})
    unknown=bool(value.get('state_unknown')) or value.get('status')=='state_unknown'
    stopped=bool(value.get('batch_stopped')) or value.get('status') in {'partial','truncated','incomplete'}
    complete=value.get('status') in {'complete','completed','skipped'} or ('completed' in value and not unknown and not stopped and not value.get('failed'))
    partial=bool(value.get('held')) or bool(value.get('failed')) and bool(value.get('completed'))
    reason=value.get('stop_reason')
    uncertain_quality=reason in {'quality_storage_unknown','quality_response_unknown'}
    state='unknown' if unknown or uncertain_quality else 'stopped' if stopped else 'partial' if partial else 'completed' if complete else 'failed'
    code=reason if uncertain_quality else 'state_unknown' if unknown else reason if stopped and reason in {'common_failure','retry_registered','provider_not_reusable','quality_storage_unknown','quality_provider_stop','quality_response_unknown','quality_item'} else 'batch_stopped' if stopped else 'completed' if complete else 'worker_failed'
    return dict(state=state,code=code,counts=counts)


class BoundedOutput(io.StringIO):
    def write(self,value):
        if self.tell()+len(value)>1024*1024:raise ValueError('worker_output_bound')
        return super().write(value)


class ExistingWorkers:
    def __init__(self,project,*,collect=None,ai_context=None,progress=None):
        self.project,self.collect,self.ai_context=project,collect,ai_context
        self.progress=progress or (lambda counts:None)

    def fact_advice(self, request_id):
        from ingest.review_assistance import run_facts
        return run_facts(request_id,self._program_db(),self._plan_provider,self.progress)

    def quality_batch(self, request_id):
        from ingest.review_assistance import check_candidate_batch
        return check_candidate_batch(self._program_db(), self._plan_provider, request_id, self.progress)

    def quality_retry(self, request_id):
        from ingest.review_assistance import retry_quality
        return retry_quality(self._program_db(), self._plan_provider, request_id)

    def suitability(self, request_id):
        from ingest.suitability import classify_run
        return classify_run(request_id, self._program_db, self._plan_provider, self.progress)

    def translation_retry(self, request_id):
        return self._execute_command({'kind':'translation_retry','source':'all','limit':'all'}, request_id)

    def __call__(self,value):
        return self._execute_command(command(value))

    def _execute_command(self,value,request_id=None):
        try:
            if value['kind']=='collect':
                return self._collect_selected(value['source'])
            else:
                if value['kind']!='ai' and not (value['kind']=='translation_retry' and request_id):
                    raise ValueError('signed_request_id_required')
                from ingest.myseoul_ai import process_myseoul_job
                from ingest.program_ai import process_seoul_program_job
                workers = {
                    'seoul_program_v1': (process_seoul_program_job, 'summarize_program_ko'),
                    'portal_festival_v1': (None, 'summarize_program_ko'),
                    'myseoul_program_v1': (process_myseoul_job, 'summarize_myseoul_ko'),
                }
                if any(source['ai'] != 'review_only' and source['ai'] not in workers for source in SOURCES.values()):
                    return dict(state='failed',code='contract_unavailable',counts={})
                adapter,provider,close=(self.ai_context or self._ai_context)()
                try:
                    if request_id:
                        targets=adapter.invoke('translation_retry_start',{'p_run':request_id})
                        if targets is None:
                            return dict(state='stopped',code='batch_stopped',counts={})
                        result=self._ai_all(adapter,provider,'all',workers,request_id,targets)
                    else:
                        result=self._ai_all(adapter,provider,value['limit'],workers)
                finally:close()
            return result
        except Exception as error:
            code=getattr(error,'code','')
            if code in {'queue_snapshot_changed','queue_snapshot_invalid','queue_snapshot_limit'}:
                return dict(state='stopped',code=code,counts={})
            if code in {'missing_ai_provider','invalid_ai_provider','explicit_chatgpt_plan_required'}:
                return dict(state='failed',code='contract_unavailable',counts={})
            if code in {'chatgpt_plan_reauthentication_required','chatgpt_plan_login_requires_terminal','chatgpt_plan_permission_missing'}:
                return dict(state='auth_required',code='reauth_required',counts={})
            if code in {'plan_secure_store_unsupported','plan_secure_store_unavailable','plan_refresh_result_unknown'}:
                return dict(state='auth_required',code='auth_unavailable',counts={})
            return dict(state='unknown',code='state_unknown',counts={})

    def _collect_selected(self,selected):
        sources=collection_sources(selected)
        if any(SOURCES[source]['collector'] not in {'seoul_culture_v1','myseoul_v1','culture_portal_v1'} for source in sources):
            return dict(state='failed',code='contract_unavailable',counts={})
        rows=[];counts=dict(selected_sources=len(sources),completed_sources=0,unprocessed_sources=len(sources))
        for source in sources:
            try:result=outcome((self.collect or self._collect)(source))
            except Exception:result=dict(state='unknown',code='state_unknown',counts={})
            rows.append(dict(source=source,**result));counts['unprocessed_sources']-=1
            # Single-source callers retain their counters. In an all-source run,
            # the detailed counters belong to the rows, not the shared summary.
            if selected != 'all':
                counts.update(result['counts'])
            elif 'new_saved' in result['counts']:
                counts['new_saved'] = counts.get('new_saved', 0) + result['counts']['new_saved']
            if result['state']=='completed':counts['completed_sources']+=1
            if result['state']!='completed':
                return dict(state=result['state'],code=result['code'],counts=counts,sourceResults=rows)
        return dict(state='completed',code='completed',counts=counts,sourceResults=rows)

    def _ai_all(self,adapter,provider,limit,workers,request_id=None,targets=None):
        from ingest.seoul_workflow import bounded_queue_targets,process_ready_targets,QUEUE_PAGE_SIZE
        from ingest.pc_worker_queue import frozen_queue_targets
        ai_sources = tuple(key for key, source in SOURCES.items() if source['ai'] in workers)
        if request_id:
            counts=dict(selected=len(targets),completed=0,failed=0,unavailable_skipped=0,state_unknown=0)
        elif limit=='all':targets,counts=frozen_queue_targets(adapter,sources=ai_sources,progress=self.progress)
        else:targets,counts=bounded_queue_targets(adapter,max_jobs=limit,queue_pages=1,source=ai_sources)
        counts.update(items=[],held=0,batch_stopped=False,stop_reason=None,processed_items=0,confirmed_failed=0,
            chunks_total=(len(targets)+QUEUE_PAGE_SIZE-1)//QUEUE_PAGE_SIZE,chunks_done=0)
        def confirmed_failures(part):
            return sum(item['failed'] for item in part.get('items', ()) if item['terminationConfirmed'] and not item['stateUnknown'])
        def report(part=None):
            current={key:value for key,value in counts.items() if key in COUNT_KEYS and type(value) is int}
            if part is not None:
                for key in ('completed','held','failed','unavailable_skipped','state_unknown'):current[key]+=part[key]
                current['processed_items']+=len(part.get('items',[]))
                current['confirmed_failed']+=confirmed_failures(part)
            current['unprocessed']=len(targets)-current['processed_items']
            self.progress(current)
        report()
        def policy(item):
            _,summarize=workers[SOURCES[item['sourceName']]['ai']]
            return True,getattr(provider,summarize),provider.translate_ja
        def process(item):
            run,summarize=workers[SOURCES[item['sourceName']]['ai']]
            db=adapter
            if request_id:
                from ingest.translation_retry import RetryAdapter
                db=RetryAdapter(adapter,request_id,item['jobId'])
            try:
                if item.get('classificationVersion') is not None:
                    from ingest.reclassification_ai import process_reclassified_job
                    return process_reclassified_job(db,source_item_id=item['sourceItemId'],revision=item['revision'],
                        classification_version=item['classificationVersion'],queued_job_id=item['jobId'],
                        summarize_ko=getattr(provider,summarize),translate_ja=provider.translate_ja,
                        worker_id='pc-ai-'+uuid4().hex,no_retry=True, manual_quality=True)
                if run is None:
                    raise ValueError("classification_version_required")
                return run(db,source_item_id=item['sourceItemId'],revision=item['revision'],
                    summarize_ko=getattr(provider,summarize),translate_ja=provider.translate_ja,worker_id='pc-ai-'+uuid4().hex,
                    no_retry=True, manual_quality=True)
            except Exception as exc:
                # Preserve the identity of the item that actually stopped the run.
                from ingest.ai_failure_policy import unknown_failure_result
                return unknown_failure_result(exc, 'unknown')
        # Every chunk consumes only the already fixed membership. Never refill or
        # requery a shrinking offset queue after claims have begun.
        for start in range(0,len(targets),QUEUE_PAGE_SIZE):
            part=dict(completed=0,held=0,failed=0,unavailable_skipped=0,state_unknown=0,unprocessed=0)
            try:
                process_ready_targets(targets[start:start+QUEUE_PAGE_SIZE],part,process,policy_for=policy,after_each=report)
            except Exception:
                part.update(batch_stopped=True,stop_reason='state_unknown')
                part['state_unknown']+=1
            for key in ('completed','held','failed','unavailable_skipped','state_unknown'):counts[key]+=part[key]
            counts['items'].extend(part.get('items',[]));counts['processed_items']=len(counts['items'])
            counts['confirmed_failed']+=confirmed_failures(part)
            counts['unprocessed']=len(targets)-counts['processed_items']
            if part.get('batch_stopped'):
                counts.update(batch_stopped=True,stop_reason=part['stop_reason']);break
            counts['chunks_done']+=1;report()
        result=counts
        rows=[]
        for source in SOURCES:
            items=[item for item in result['items'] if item['sourceName']==source]
            if not items:continue
            row=dict(completed=sum(i['completed'] for i in items),failed=sum(i['failed']+i['retried'] for i in items),
                     held=sum(bool(i.get('held')) for i in items),state_unknown=sum(i['stateUnknown'] for i in items))
            if result['batch_stopped'] and source==result['items'][-1]['sourceName']:
                row.update(batch_stopped=True,stop_reason=result['stop_reason'])
            rows.append(dict(source=source,**outcome(row)))
        report_result = dict(**outcome(result),sourceResults=rows)
        failures = batch_failures(result['items'], result['batch_stopped'])
        job_ids = [row.get('jobId') for row in targets]
        if all(job_ids):
            report_result['jobIds'] = job_ids
        if failures:
            for failure in failures:
                if failure.get('response') or result['items'][failure['sequence']-1]['stateUnknown']:
                    title = targets[failure['sequence']-1].get('title')
                    if isinstance(title,str) and title.strip():
                        failure['title'] = ' '.join(title.split())[:500]
            report_result['failures'] = failures
        return report_result

    def _collect(self,source):
        collector=SOURCES[source]['collector']
        if collector=='seoul_culture_v1':
            # Reuse the exact bounded 2,000-row/two-HTTP/new-only CLI, without shell/subprocess.
            from run_seoul_program_collection import main
            output=BoundedOutput()
            with redirect_stdout(output):main(['--project-ref',self.project,'--execute'])
            lines=output.getvalue().strip().splitlines()
            return json.loads(lines[-1]) if lines else None
        if collector=='myseoul_v1':
            from run_myseoul_collect import execute_collection
            return execute_collection(SimpleNamespace(project_ref=self.project))
        if collector=='culture_portal_v1':
            from run_culture_portal_collect import execute_collection
            return execute_collection(SimpleNamespace(project_ref=self.project))
        raise ValueError('unsupported_collector')

    def _plan_provider(self):
        # Only an explicit, verified AI click reaches these imports/credentials.
        from ingest.ai_provider import require_ai_provider,require_provider_key,ProviderError,create_provider_adapter
        from ingest.chatgpt_plan_auth import authenticate_worker
        from ingest.chatgpt_plan_sessions import PlanSessionManager
        name=require_ai_provider()
        if name!='chatgpt_plan':raise ProviderError('explicit_chatgpt_plan_required')
        key=require_provider_key(name)
        from ingest.chatgpt_plan_protocol import PROGRAM_PLAN_MODEL
        manager=PlanSessionManager(model=PROGRAM_PLAN_MODEL)
        class ReuseOnly:
            def acquire(self):return manager.acquire(allow_login=False)
        session=authenticate_worker(manager=ReuseOnly())
        return create_provider_adapter(name,key,plan_session=session,program=True)

    def _program_db(self):
        from ingest.program_ai import ProgramAIAdapter
        from ingest.supabase_store import create_ingest_client
        url=os.environ.get('SUPABASE_URL','')
        if url.rstrip('/')!=f'https://{self.project}.supabase.co':
            raise ValueError('wrong_project')
        client=create_ingest_client(url,os.environ.get('SUPABASE_SERVICE_KEY',''))
        return ProgramAIAdapter.from_supabase(client)

    def _ai_context(self):
        from ingest.ai_provider import close_provider_adapter
        provider=self._plan_provider()
        try:
            db=self._program_db()
            return db,provider,lambda:close_provider_adapter(provider)
        except Exception:
            close_provider_adapter(provider);raise
