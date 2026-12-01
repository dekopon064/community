// Reconstructed from the example in the review request, not a production record.
export function sculptureFixture(template) {
  const dto=structuredClone(template);
  dto.source={...dto.source,title:'[서울시청] 제3회 서울조각페스티벌',
    url:'https://culture.seoul.go.kr/culture/culture/cultureEvent/view.do?cultcode=158899&menuNo=200010'};
  const posters=[
    '제3회 서울조각페스티벌 《예술의 도시, 산들바람 타고》 전시기간 8.29. - 11.30.',
    '열린송현 녹지광장과 뚝섬한강공원에서 초청 작가가 참여한 야외전시가 진행되며, 개막식과 체험 프로그램도 열립니다.',
    '프로그램 일정 개막식 8.29.(토) 18:00~19:00 (60분) 야외 영화관 8.29.(토)~8.30.(일) 19:00~21:00 (120분) 조각놀이터 8.29.(토)~8.30.(일) 16:00~21:00 (300분) 8.31.(월)~9.4.(금) 17:00~21:00 (240분)',
    '조각작품과 어우러지는 현대무용 및 음악공연을 시작으로 시민에게 문화 콘텐츠를 선보입니다.'
  ];
  const hours='[전시] 상시운영 [프로그램] 토 16:00~21:00, 일 14:00~21:00, 월-금 17:00~21:00';
  const fields=Object.entries({venue:'열린송현녹지광장, 뚝섬한강공원',period:'2026-08-29\n~\n2026-11-30',hours,audience:'누구나',fee:'무료'}).map(([field,value])=>({field,value}));
  const description="해당 행사 상세 정보는 상단의 홈페이지 바로가기에서 참고 부탁드립니다.";
  dto.source.body=[...fields.map(f=>'[기본 정보] '+f.field+'\n'+f.value),'[상세 본문] description\n'+description,...posters.map(t=>'[이미지 대체텍스트 · 이미지 대조 필요] poster_text\n'+t)].join('\n\n');
  dto.collectionReview={...dto.collectionReview,officialLinks:['https://artinseoul.kr/'],matches:[],
    festival:{category:'축제-문화/예술',fields,periodConflict:false,facilityOnly:false},
    issues:[{field:'scope',code:'portal_scope_unconfirmed',evidence:['축제-문화/예술',description]},
      {field:'booking',code:'portal_booking_unknown',evidence:[]},{field:'poster_text',code:'portal_image_evidence',evidence:posters},
      {field:'hours',code:'portal_information_conflict',evidence:[hours,...posters]}]};
  dto.reasons=['portal_facts_review',...dto.collectionReview.issues.map(i=>i.code)];
  return dto;
}
