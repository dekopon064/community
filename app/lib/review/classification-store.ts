import { festivalFactCommand, classificationMissing, classificationCommand, classificationDetail, classificationApplyCommand } from './classification';
import { ReviewFailure } from './contracts';
import {festivalOutstanding,festivalFactFields,festivalConfirmable,initialFestivalSchedule} from './festivalFactFields';
import {DatabaseReviewStore, type RpcClient} from './database-store';
import {festivalSessionReview} from './festivalSessions';

export class ClassificationStore {
  constructor(private client: RpcClient) {}
  private async invoke(name: string, args: Record<string, unknown>, id: string) {
    try {
      const { data, error } = await this.client.rpc(name,args);
      if (error) throw new ReviewFailure(error.code === 'PT409' || error.code === 'PT403' ? 'conflict' : error.code === 'PT422' ? 'invalid_input' : error.code === 'PT404' ? 'not_found' : 'unavailable');
      return classificationDetail(data,id);
    } catch(e) { if(e instanceof ReviewFailure) throw e; throw new ReviewFailure('unavailable'); }
  }
  get(id: string) { return this.invoke('admin_review_classification_detail',{p_id:id},id); }
  async save(id: string, c: ReturnType<typeof classificationCommand>, actor: string) {
    const saved=await this.invoke('admin_review_reclassify',{p_id:id,p_revision:c.revision,p_version:c.version,p_classification_version:c.classificationVersion,p_facts:c.facts,p_filters:c.filters,p_note:c.note,p_actor:actor},id);
    if(!saved.ready&&saved.active&&saved.editable&&saved.portalQueueAllowed===true){
      // The classification transaction already succeeded. If the subsequent
      // queue response is lost, read back both states before allowing any retry.
      try {
        return await this.writeFestival(id,saved,{revision:saved.revision,version:saved.version,
          classificationVersion:saved.classificationVersion,values:{},overall:'',sessions:''},actor,true);
      }catch{throw new ReviewFailure('unavailable');}
    }
    return saved;
  }
  async saveFestivalFacts(id:string,c:ReturnType<typeof festivalFactCommand>,actor:string) {
    return this.writeFestival(id,await this.get(id),c,actor,false);
  }
  private async writeFestival(id:string,current:Awaited<ReturnType<ClassificationStore['get']>>,c:ReturnType<typeof festivalFactCommand>,actor:string,afterClassification:boolean) {
    if(current.ready||!current.editable||!current.active||current.portalQueueAllowed!==true||
      current.revision!==c.revision||current.version!==c.version||current.classificationVersion!==c.classificationVersion)
      throw new ReviewFailure('conflict');
    const source=await new DatabaseReviewStore(this.client).get('facts',id);
    if(source.kind!=='facts'||source.status!=='open'||source.source.name!=='seoul_culture_portal'||
      !source.collectionReview?.festival||source.collectionReview.observedRevision!==c.revision||source.revision!==c.revision)
      throw new ReviewFailure('conflict');
    if(afterClassification){
      const draft=current.portalProgress??initialFestivalSchedule(source.collectionReview,source.source.body);
      c={...c,overall:draft.overall,sessions:draft.sessions,values:current.portalProgress?.values??{}};
    }
    const fields=festivalFactFields(source.collectionReview,source.source.body,current);
    if(Object.keys(c.values).some(k=>!fields.some(f=>f.key===k) && current.portalProgress?.values[k]!==c.values[k]))throw new ReviewFailure('invalid_input');
    c={...c,values:{...Object.fromEntries(Object.entries(current.portalProgress?.values??{}).filter(([key])=>!fields.some(f=>f.key===key))),...c.values}};
    const wholeField=fields.find(f=>f.wholeHours);
    if(wholeField)c={...c,overall:c.values[wholeField.key]??''};
    const finish=!festivalOutstanding(fields,c.values).length &&
      !classificationMissing(current.facts,current.filters).length && current.sourceReasons.every(r=>festivalConfirmable.has(r));
    if(afterClassification&&!finish)return current;
    const notices=finish?festivalSessionReview(source.collectionReview,source.source.body)?.conflicts:undefined;
    const args={p_id:id,p_revision:c.revision,p_version:c.version,
      p_classification_version:c.classificationVersion,p_values:c.values,p_overall:c.overall,p_sessions:c.sessions,
      p_finish:finish,p_actor:actor};
    if(notices?.length)return this.invoke('admin_save_portal_session_review',{...args,p_notices:notices},id);
    return this.invoke('admin_save_portal_fact_values',args,id);
  }
  apply(id:string,c:ReturnType<typeof classificationApplyCommand>,actor:string){return this.invoke('admin_review_apply_public_classification',{p_id:id,p_revision:c.revision,p_version:c.version,p_classification_version:c.classificationVersion,p_publication_version:c.publicationVersion,p_content:c.content,p_body_reviewed:c.bodyReviewed,p_note:c.note,p_actor:actor},id);}
}
