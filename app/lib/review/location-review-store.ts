import { ProgramReviewStore } from './program-store';
import { MySeoulReviewStore } from './myseoul-store';
import { DatabaseReviewStore } from './database-store';
import { venueDescription } from './location-venues';
import { ReviewFailure } from './contracts';
import type {RpcClient} from './database-store';
import type {LocationReview} from './location-research-handler';

export async function readLocationReview(client:RpcClient,id:string,source:string):Promise<LocationReview>{
  if(source==='seoul_culture_portal'){
    const item=await new DatabaseReviewStore(client).get('facts',id);
    if(item.kind!=='facts'||item.source.name!==source)throw new ReviewFailure('not_found');
    const review=item.collectionReview;
    const current=review?.observedRevision===item.revision?review:undefined;
    const venues=current?.festival?.fields.filter(f=>f.field==='venue').map(f=>f.value)??[];
    const conflicts=current?.issues.filter(issue=>issue.field==='venue').flatMap(issue=>issue.evidence)??[];
    const posters=current?.issues.filter(issue=>issue.field==='poster_text').flatMap(issue=>issue.evidence)??[];
    const body=item.source.body.replace(/\[기본 정보\] venue\s*\n([^\n]+)/g,'장소: $1');
    return {...item,originalText:[item.source.body,...venues,...posters].join('\n\n'),officialLinks:current?.officialLinks,factsVersion:null,facts:{description:venueDescription([...venues,...conflicts],[body,...posters])}};
  }
  if(source==='myseoul_program'){
    const item=await new MySeoulReviewStore(client).get(id);
    const description=venueDescription([item.facts.venue,item.observedFacts.venue],
      [item.facts.description,item.observedFacts.description,item.source.body,...[item.facts.meeting_evidence,item.facts.activity_evidence].flatMap(v=>Array.isArray(v)?v:[])]);
    return {...item,originalText:[item.source.body,item.observedFacts.venue,item.observedFacts.description].join('\n\n'),factsVersion:Number(item.factsVersion),facts:{description}};
  }
  if(source!=='seoul_reservation')throw new ReviewFailure('invalid_input');
  const item=await new ProgramReviewStore(client).get(id);
  const description=item.facts.description;
  if(typeof description!=='string')throw new ReviewFailure('unavailable');
  return {...item,facts:{description},factsVersion:Number(item.factsVersion)};
}
