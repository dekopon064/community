import {parse} from 'next/dist/compiled/node-html-parser';
import {officialLocationUrl} from './location-research';

export async function readOfficialPage(url:string):Promise<string>{
  const response=await fetch(officialLocationUrl(url),{redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(5000)});
  if(!response.ok||!response.headers.get('content-type')?.toLowerCase().includes('text/html')){
    await response.body?.cancel();throw Error('official_page_unavailable');
  }
  const reader=response.body?.getReader();
  if(!reader)throw Error('official_page_empty');
  const decoder=new TextDecoder(),parts:string[]=[];
  let size=0;
  while(true){
    const {value,done}=await reader.read();if(done)break;
    size+=value.length;
    if(size>1024*1024){await reader.cancel();throw Error('official_page_too_large');}
    parts.push(decoder.decode(value,{stream:true}));
  }
  const doc=parse(parts.join('')+decoder.decode());
  for(const el of doc.querySelectorAll('script,style,header,footer,nav,form,aside,[hidden]'))el.remove();
  return (doc.querySelector('main')??doc.querySelector('body')??doc).structuredText;
}
