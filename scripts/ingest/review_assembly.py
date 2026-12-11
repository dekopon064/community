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


# A different reservation channel, unit, priority and availability limit are
# independent conditions. A patch must not silently trade one for another.
_BOOKING = re.compile(r'예약|신청|접수|予約|申(?:し)?込|受付')
_UNIT = re.compile(r'개인별(?:로)?|각자|한\s*명씩|1인씩|개별(?:적으로)?|個人ごとに|個別に|各自で?|一人ずつ|1人ずつ|대표자(?:가)?|代表者(?:が)?')
_ROUTE = re.compile(r'(?:와|과|처럼)\s*동일하게|(?:같은|동일한)\s*(?:예약\s*|신청\s*)?(?:방식|경로|절차|사이트)|と同様に|同じ(?:方法|手続)')
_EXPLICIT_UNIT = re.compile(r'개인별|각자|한\s*(?:명|사람)씩|1인씩|개별|대표자|본인만|각\s*참가자|각각\s*(?:신청|예약)|個人ごと|個別|各自|一人ずつ|代表者')
_TERMS = (
    ('priority', r'우선|優先'),
    ('remaining', r'(?:잔여|남은|빈)\s*(?:인원|자리|좌석|정원|석)|잔여분|残り(?:の)?(?:定員|席|枠|人数)|残席|空き(?:が|枠|席)'),
    ('remaining', r'(?:인원|정원|자리|좌석|때|경우)만|한해|한하여|のみ|限り|限って'),
    ('same_day', r'당일|当日'),
    ('walk_in', r'현장|現地|会場'),
    ('prebook', r'사전\s*(?:신청|예약)|事前(?:申込|予約)'),
)


def booking_guard(before, after, quote, evidence):
    if not after or not _BOOKING.search(before+after):
        return ''
    for code,pattern in _TERMS:
        if len(re.findall(pattern,before)) > len(re.findall(pattern,after)):
            return code
    # Restrict removal of a registration unit to a minimal edit grounded in
    # an explicit comparison of booking routes, without contrary instructions.
    old = list(_UNIT.finditer(before))
    if [m[0] for m in old] == _UNIT.findall(after):
        return ''
    if (len(old)!=1 or re.search('대표자|代表者',old[0][0]) or
            not any(_BOOKING.search(line) and _ROUTE.search(line) for line in re.split(r'[。.!?\n]',quote))):
        return 'booking_unit'
    if any(_EXPLICIT_UNIT.search(line) and _BOOKING.search(line) for text in evidence for line in text.splitlines()):
        return 'booking_unit'
    unit=old[0]
    left,right=before[:unit.start()],before[unit.end():]
    if after not in (left+right, left+right.removeprefix(' ')):
        return 'booking_unit'
    return ''


def is_booking_unit(phrase, before):
    return _UNIT.fullmatch(phrase) and _BOOKING.search(before)


def review_focus(reason, before):
    """Keep only one locally verified phrase from the candidate, never proposed prose."""
    phrases={p for p in re.findall(r'[‘「“]([^’」”\n]{2,42})[’」”]',reason)
             if p.strip()==p and 0<=before.find(p)==before.rfind(p) and p!=before}
    return next(iter(phrases)) if len(phrases)==1 else ''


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


_FEES={'体験料':'체험비','参加費':'참가비','受講料':'수강료'}
_DAYS={'当日':'당일','翌日':'다음날','다음날':'다음날'}
_OWNER=r'이용자이름으로|이용자명의로|이용자명으로|신청자명의로|신청자이름으로|신청자명으로'
_PAY=r'(?:입금해(?:주세요|주시기바랍니다)|입금부탁드립니다|입금을부탁드립니다)'


def payment_signature(text):
    line=normalize(text).rstrip('.。')
    ko=re.fullmatch(r'신청(당일|다음날)(?:에)?('+_OWNER+r')?(체험비|참가비|수강료)[을를]?'+_PAY,line)
    ja=re.fullmatch(r'申(?:し)?込(?:み)?(当日|翌日)に、?(利用者名義で|利用者名で|申込者名義で)?(体験料|参加費|受講料)を(?:振り込んで|お振り込み)ください',line)
    if not (ko or ja):
        return None
    day,owner,fee=(ko or ja).groups()
    return (_DAYS.get(day,day),_FEES.get(fee,fee),
            'applicant' if owner and owner.startswith(('신청자','申込者')) else 'user' if owner else '')


def _payer(sentence):
    m=re.fullmatch(r'입금(?:시|할때)(?:에는|에|는)?('+_OWNER+r')'+_PAY,normalize(sentence).rstrip('.'))
    if m:
        return 'user' if m[1].startswith('이용자') else 'applicant'


def _restricted(text):
    return bool(re.search(r'(?:만|에한해|의경우|한정|전용|제외|만해당|에한함)[:.\]]?$',normalize(text)))


def _qualification(text):
    return bool(re.search(r'명의|이름으로|명으로|입금자|예외|단,|다만|제외|입금기한|(?:다음날|당일).*입금',normalize(text)))


def _payment_spans(text,short,full):
    # Keep the original slice, including separators. Never join two fields,
    # cross a heading, skip an unrelated sentence or scan past a blank line.
    lines=list(re.finditer(r'[^\r\n]+?(?:[.!?](?=[ \t\r\n]|$)|(?=\r|\n|$))',text))
    for i,line in enumerate(lines):
        first=normalize(line[0]).rstrip('.')
        fee_only=first in (short[1]+'를입금해주세요',short[1]+'을입금해주세요',short[1]+'입금안내',short[1]+'입금안내입니다')
        if '\t' in line[0] or '|' in line[0]:
            continue
        if not fee_only and payment_signature(line[0])!=short:
            continue
        def near(j):
            if j<0 or j>=len(lines):
                return ''
            left,right=sorted((i,j))
            for k in range(left,right):
                gap=text[lines[k].end():lines[k+1].start()]
                if '\t' in lines[k+1][0] or '|' in lines[k+1][0]:
                    return ''
                if not re.fullmatch(r'[ ]*(?:\r?\n)?[ ]*',gap):
                    return ''
            return lines[j][0].strip()
        if _restricted(near(i-1)):
            yield ''
            continue
        j=i+1
        if fee_only:
            date=normalize(near(j)).rstrip('.')
            if date not in ('입금기한은신청'+short[0]+'입니다','신청'+short[0]+'에입금해주세요'):
                yield ''
                continue
            j+=1
        elif normalize(near(j)).rstrip('.') in ('입금시유의사항입니다','입금시다음사항을확인해주세요'):
            j+=1
        payer=_payer(near(j))
        if not payer or payer!=full[2] or _qualification(near(j+1)):
            yield ''
            continue
        yield text[line.start():lines[j].end()].strip()


def payment_proof(fragment,anchor,quote,evidence):
    """Return only a contiguous, validated proof and a closed diagnostic code."""
    short,full=map(payment_signature,(fragment,anchor))
    if not short or not full or short[:2]!=full[:2] or short[2] and short!=full:
        return '', 'payment'
    source=payment_signature(quote)
    if source==full:
        # A quotation cut out of a longer conditional sentence is not
        # sufficient to promote a scoped instruction to a general rule.
        found=False
        for text in set(evidence):
            if quote not in text:
                continue
            lines=['',*text.splitlines(),'']
            indices=[i for i,line in enumerate(lines) if quote in line]
            if (len(indices)!=1 or payment_signature(lines[indices[0]])!=full
                    or _restricted(lines[indices[0]-1]) or _qualification(lines[indices[0]+1])):
                return '', 'payment_context'
            found=True
        return (quote,'') if found else ('','payment_context')
    if source and source!=short:
        return '', 'payment'
    if not full[2] or not quote.strip():
        return '', 'payment'
    # Repeated copies of a source snapshot are harmless. Multiple matching
    # procedures within one snapshot, or contradictory evidence, are not.
    proofs=set()
    for text in set(evidence):
        if short[1] not in text:
            continue
        # An independently stated and conflicting payer or deadline for the
        # same charge must never be resolved by picking the convenient span.
        for line in text.splitlines():
            claimed=payment_signature(line)
            if claimed and claimed[1]==full[1] and claimed not in (short,full):
                return '', 'payment_context'
        spans=list(_payment_spans(text,short,full))
        if len(spans)>1:
            return '', 'payment_context'
        if spans:
            proofs.update(spans)
    if len(proofs)!=1:
        return '', 'payment_context'
    proof=next(iter(proofs))
    # A random overlapping token does not identify a payment procedure.
    cited=normalize(quote).rstrip('.')
    if (proof and len(proof)<=400 and normalize(proof).startswith(cited)
            and (source==short or cited==normalize(proof).rstrip('.') or
                 cited in (short[1]+'입금안내',short[1]+'입금안내입니다',short[1]+'를입금해주세요',short[1]+'을입금해주세요'))):
        return proof,''
    return '', 'payment_context'


def repeated_instruction(fragment,anchor,quote,headings):
    # Only self-contained, unchanged instructions. A condition fragment,
    # a scope-changing heading or a loose paraphrase is not proof.
    line=normalize(fragment)
    if not line or line!=normalize(anchor) or line!=normalize(quote):
        return False
    if re.search(r'제외|한정|에한해|대상자|만가능|단체|보호자|限定|以外|団体|保護者|https?://',line):
        return False
    if headings in ('신청 방법','申請方法','申込方法','申し込み方法'):
        return bool(re.fullmatch(r'(?:공식)?(?:홈페이지|누리집|예약사이트)에서(?:신청|예약)해주세요[.]?',line))
    if headings in ('장소','장소 안내','장소·집결','주요 내용','이용 안내'):
        return bool(re.fullmatch(r'(?:관람장소|행사장소|집결장소):[가-힣A-Za-z0-9·-]{2,40}',line))
    return False


def grade_guard(before,after):
    def grades(line):
        return re.findall(r'(?:초등(?:학교|고학년)?|小学校)?(\d{1,2})[~～〜-](\d{1,2})(?:학년|年生)',normalize(line))
    old,new=grades(before),grades(after)
    if old and old!=new:
        return 'grade_range' if new else 'grade_missing'
    return ''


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
