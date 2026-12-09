"""Closed, evidence-bound draft operations. Never persist rejected model prose."""
import hashlib
import re


def anchor_lines(content):
    return {field: {f'@L{i}': line for i,line in enumerate(body.splitlines(),1)
                    if line.strip() and len(line)<=1200}
            for field,body in content.items() if field.startswith('content')}


def normalize(line):
    # Search only. Apply against the original, including Markdown hard breaks.
    return re.sub(r'\s+', '',line.replace('**','').replace('：',':').rstrip().removesuffix('\\'))


def locate(body,token,refs):
    if not token.strip():
        return '', 'location_missing'
    if re.fullmatch(r'@L\d+',token):
        token=refs.get(token,'')
        if not token:
            return '', 'location_missing'
    matches=[line for line in body.splitlines() if normalize(token)==normalize(line)]
    if len(matches)>1:
        return '', 'location_multiple'
    if matches and len(matches[0])<=1200:
        token=matches[0]
    start=body.find(token)
    if start<0:
        return '', 'location_missing'
    if body.find(token,start+1)>=0:
        return '', 'location_multiple'
    return token,''


def condition(line):
    match=re.fullmatch(r'\s*[-*•]\s*(?:참가 조건|参加条件)\s*[:：]\s*(.+)',line.replace('**',''))
    return match[1] if match else line


def identity(role,quote):
    return role+'_'+hashlib.sha256(normalize(quote).encode()).hexdigest()[:16]


def diagnostic(raw,code):
    # Only closed enum values, never a rejected response or guessed cause.
    return dict(code=code,operation=raw['operation'],assessment=raw['kind'])


def protected_difference(before,after):
    def numbers(text):
        return sorted(map(int,re.findall(r'\d+',re.sub(r'(?<=\d),(?=\d{3}(?!\d))','',text))))
    if numbers(before)!=numbers(after):
        return 'numbers'
    if re.search(r'필수|의무|권장|동반|必須|必要|同伴|推奨|おすすめ',before):
        return 'obligation'
    return 'scope'


def coverage(row,content):
    """Only downgrade repetition of a grounded, positively described viewing activity."""
    if row.get('comparison')!='summary_omission' or row.get('basis')!='source':
        return False
    lang=row['field'][-2:]
    if row['field']!='content'+lang:
        return False
    summary=content.get('summary'+lang,'')
    quote=row['quote']
    body=row['before']
    if not quote or re.search(r'온라인|비대면|영상|불가|예약|제한|별도|오직|않|없|만\s|금지|원격|필수|제외|オンライン|映像|限定|予約|不可|できな|のみ|ません|別途|必須|除く|有料|[₩円원]\s*\d',summary+body+quote):
        return False
    # Localized summaries must each contain the viewing subject. Never infer
    # physical access from a summary about an online talk or a specific session.
    subject=re.fullmatch(r'(.{2,55}?)(?:을|를)\s*직접\s*(?:마주\s*하고|보고|관람하고|살펴보고)',quote)
    if not subject or re.search(r'\d(?!\d*세기)|기간|시각|신청|대상|요금|할인|시간|체험비|투어|공연',quote):
        return False
    ko=content.get('summaryKo','')
    if not normalize(subject[1]) in normalize(ko) or not re.search('살펴보|관람|둘러보',ko):
        return False
    if lang=='Ko':
        return bool(re.search(r'보존한\s*(?:전시관|박물관|전시장)에서',body) and '해설' in summary)
    return bool(re.search(r'保存した(?:展示館|博物館|展示場)で',body)
                and re.search(r'(痕跡|遺跡|遺構|遺物).{0,30}(たどる|見学|見る)',summary)
                and '解説' in summary)


def payment_signature(text):
    """Full instruction only. Missing payer in a shorter instruction is allowed."""
    line=normalize(text).rstrip('.。')
    ko=re.fullmatch(r'신청당일(이용자이름으로|이용자명의로|신청자명의로)?(체험비|참가비|수강료)[을를]?입금해주세요',line)
    ja=re.fullmatch(r'申(?:し)?込(?:み)?当日に、?(利用者名義で|利用者名で|申込者名義で)?(体験料|参加費|受講料)を(?:振り込んで|お振り込み)ください',line)
    if not (ko or ja):
        return None
    owner,fee=(ko or ja).groups()
    return ({'体験料':'체험비','参加費':'참가비','受講料':'수강료'}.get(fee,fee),
            'applicant' if owner and owner.startswith(('신청자','申込者')) else 'user' if owner else '')


def payment_match(fragment,anchor,quote,evidence):
    short,full,source=map(payment_signature,(fragment,anchor,quote))
    if not short or not full or not source or not short[0]==full[0]==source[0]:
        return False
    if any(owner and owner!=full[1] for owner in (short[1],source[1])):
        return False
    # A payer not present in the short quote must be grounded elsewhere.
    return full==source or any(payment_signature(line)==full for text in evidence for line in text.splitlines())


def photo_sentence(fragment,anchor,quote,ja):
    """Build from the unchanged request + a controlled outcome, never the AI's prose."""
    if not re.fullmatch(r'(?:사진)?촬영을?원하지않(?:는경우|으시면|으면)(?:사전에|미리)(?:말씀해|알려)주시면(?:촬영대상에서)?제외해드립니다[.]?',normalize(quote)):
        return ''
    if ja:
        if normalize(fragment) not in ('除外します。','外します。','対象から外します。'):
            return ''
        if not re.fullmatch(r'(?:写真)?撮影を希望(?:しない場合は|されない方は|しない方は)、?事前にお申し出ください。',normalize(anchor)):
            return ''
        return anchor+'撮影対象から除外します。'
    if normalize(fragment)!='제외해드립니다.' or not re.fullmatch(
            r'(?:사진)?촬영을?원하지않(?:으면|는경우)(?:미리|사전에)말씀해주세요[.]',normalize(anchor)):
        return ''
    return anchor+(' 사진' if '사진' in quote else '')+' 촬영 대상에서 제외해 드립니다.'


def restriction_risk(before,after):
    """Preserve quantifiers and scope roles when the model offers a rewrite."""
    if not after or before==after:
        return False
    rules=(r'일부|一部',r'전체|모든|全員|すべて',r'본인만|本人のみ',r'동반자|同伴者',
           r'수강료|受講料',r'재료비|材料費',r'회당|各回',r'1회\s*예약|1回の予約',
           r'해설을?\s*(?:원|희망)|解説を希望',r'어린이|子供|子ども|お子さま',r'단체|団体',
           r'보증금|保証金',r'취소될 수|キャンセルされる場合',r'예약\s*필수|予約必須')
    return any(bool(re.search(role,before))!=bool(re.search(role,after)) for role in rules)


def photo_intent(text,ja):
    # Legacy move_to clients provide prose. Treat it only as a signal,
    # never as trusted output. New move_target clients need no prose.
    if re.search(r'参加|참가|참여|入場|禁止|금지|不要|必要ありません|全員|모두|않아도|無断|費用|料金|https?://|\d',text):
        return False
    if ja:
        return bool(re.search(r'事前に.*(?:申し出|申告)',text) and
                    re.search(r'撮影の?対象から(?:除外し|除外され|外し|外れ)ます。$',text))
    return bool(re.search(r'(?:미리|사전).*(?:말씀|알려)',text) and
                re.search(r'촬영(?:\s*대상)?에서\s*제외(?:해\s*드립니다|됩니다)[.]$',text))
