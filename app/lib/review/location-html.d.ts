declare module 'next/dist/compiled/node-html-parser' {
  interface OfficialPageElement {
    structuredText:string;
    querySelector(selector:string):OfficialPageElement|null;
    querySelectorAll(selector:string):OfficialPageElement[];
    remove():void;
  }
  export function parse(html:string):OfficialPageElement;
}
