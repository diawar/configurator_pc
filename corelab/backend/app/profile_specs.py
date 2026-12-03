"""Positive, model-specific evidence from public manufacturer specifications."""
import re
from html.parser import HTMLParser
from urllib.parse import quote, unquote, urlsplit

DOMAINS = {
    'kingston': ('kingston.com',), 'corsair': ('corsair.com',),
    'goodram': ('goodram.com',), 'g.skill': ('gskill.com',), 'team': ('teamgroupinc.com',), 'apacer': ('apacer.com',),
    'asus': ('asus.com',), 'gigabyte': ('gigabyte.com',), 'asrock': ('asrock.com',),
    'msi': ('msi.com',), 'maxsun': ('maxsun.com', 'maxsun.com.cn'),
    'lexar': ('lexar.com',),
}
CODES = {'ram': 'memory_profiles', 'motherboard': 'motherboard_memory_profiles'}


def official(url, brand):
    try:
        p = urlsplit(url)
        return (p.scheme == 'https' and p.port in (None, 443) and not p.username and not p.password
                and any(p.hostname == d or (p.hostname or '').endswith('.' + d)
                        for d in DOMAINS.get(brand.casefold(), ())))
    except ValueError:
        return False


def candidates(brand, article):
    brand = brand.casefold()
    if not re.fullmatch(r'[A-Za-z0-9 ()_./+\-]{2,100}', article) or '..' in article:
        return []
    slug = re.sub('[^a-zA-Z0-9]+', '-', article).strip('-')
    if brand == 'kingston':
        return ['https://www.kingston.com/datasheets/' + article.replace('/', '_') + '.pdf']
    if brand == 'msi':
        return ['https://www.msi.com/Motherboard/' + slug.upper() + '/Specification']
    if brand == 'apacer' and article.upper().startswith('AH5'):
        return ['https://www.apacer.com/upload/media/download/ZADAK/Data%20Sheet_NOX%20RGB%20DDR5.pdf',
                'https://www.apacer.com/upload/media/download/Personal-biz/Specification%20Sheet/Data%20Sheet_PANTHER%20RGB%20DDR5.pdf',
                'https://www.apacer.com/upload/media/download/Personal-biz/Specification%20Sheet/Data%20Sheet_NOX%20TUF%20DDR5.pdf',
                'https://www.apacer.com/upload/media/download/Personal-biz/Specification%20Sheet/Gaming/Data%20Sheet_NOX%20DDR5.pdf']
    if brand == 'goodram' and article.upper().startswith('IR-'):
        return ['https://www.goodram.com/wp-content/uploads/datasheet-irdm-ddr5_dimm-2.5-eng-2.pdf']
    if brand == 'asrock':
        return ['https://download.asrock.com/Manual/' + quote(article.replace('/', ''), safe='') + '.pdf']
    if brand == 'gigabyte':
        return ['https://www.gigabyte.com/Motherboard/' + slug.upper() + '/sp']
    if brand == 'corsair':
        return ['https://www.corsair.com/us/en/p/memory/' + quote(article.lower(), safe=''),
                'https://www.corsair.com/uk/en/explorer/diy-builder/memory/introducing-corsair-xmp-and-expo-compatible-dual-profiles/']
    if brand == 'asus':
        family = article.split()[0].lower()
        if family in ('prime', 'proart', 'tuf'):
            family = 'tuf-gaming' if family == 'tuf' else family
            return [f'https://www.asus.com/motherboards-components/motherboards/{family}/{slug.lower()}/techspec/']
        if family == 'rog' and len(article.split()) > 1:
            base = f'https://rog.asus.com/motherboards/rog-{article.split()[1].lower()}/{slug.lower()}'
            return [base + '/spec/', base + '-model/spec/']
    if brand == 'maxsun':
        return [f'https://www.maxsun.com/{region}products/{slug.lower()}' for region in ('', 'pt/')]
    return []


class SpecHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts, self.headings = [], []
        self.hidden = 0
        self.heading = None

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style'):
            self.hidden += 1
        if tag in ('title', 'h1'):
            self.heading = []
        meta = dict(attrs)
        if tag == 'meta' and meta.get('property') == 'og:title':
            self.headings.append(meta.get('content', ''))

    def handle_endtag(self, tag):
        if tag in ('script', 'style'):
            self.hidden = max(0, self.hidden - 1)
        if tag in ('title', 'h1') and self.heading is not None:
            self.headings.append(' '.join(self.heading))
            self.heading = None

    def handle_data(self, data):
        line = ' '.join(data.split())
        if line and not self.hidden:
            self.parts.append(line)
            if self.heading is not None:
                self.heading.append(line)


def evidence(group, brand, article, url, title, text, kind):
    if not article or not official(url, brand):
        return None
    brand = brand.casefold()
    article = article.strip()
    exact = re.compile(r'(?<![\w./+-])' + re.escape(article) + r'(?![\w./+-])', re.I)
    lines = [' '.join(s.split()) for s in text.replace('®', '').replace('™', '').splitlines() if s.strip()]
    statements = []
    if group == 'motherboard':
        if kind == 'pdf':
            filename = unquote(urlsplit(url).path.rsplit('/', 1)[-1]).casefold()
            model = article.casefold().replace('/', '')
            shared_asrock_manual = brand == 'asrock' and model.endswith(' wifi') and filename == model[:-5] + '.pdf'
            if (brand != 'asrock' or
                    not (filename == model + '.pdf' or shared_asrock_manual)
                    or not any(s.casefold() == article.casefold() for s in lines[:450])):
                return None
            # PDF line wrapping frequently splits the names of the two profiles.
            lines = [line + ' ' + lines[i + 1] if i + 1 < len(lines)
                     and re.match(r'^(?:Profiles for Overclocking|\(EXPO\)|memory modules)', lines[i + 1], re.I)
                     else line for i, line in enumerate(lines)]
        else:
            headings = re.split(r'\s+\|\s+|｜', title)
            if brand == 'gigabyte' and '(rev.' in title.casefold() and '(rev.' not in article.casefold():
                return None
            for raw in headings:
                name = re.split(r' - (?:Tech Specs|Specifikationer|Specifications?|Technische Daten|Технические характеристики)| Motherboard(?: Specifications)?\s*[-|]', raw, flags=re.I)[0]
                name = re.sub(r'^(?:ASRock\s*>?\s+|MSI\s+|ASUS\s+|GIGABYTE\s+)', '', name, flags=re.I)
                if name.strip().casefold() == article.casefold():
                    break
            else:
                return None
        for s in lines:
            if len(s) > 450 or re.search(r'\b(?:if|vary|risk|may|not|without|only|except|some|identifier)\b', s, re.I):
                continue
            if re.search(r'(?:supports?|support for) (?:(?:Intel |AMD )?(?:extreme memory profiles?|extended profiles?|EXPO|XMP)|memory overclocking and)|^(?:extreme memory profile \(XMP\)|extended profiles for overclocking \(EXPO\)|\(XMP\) memory module|XMP\s*3\.0(?: OC)?$)|A-XMP OC MODE|(?:XMP|EXPO) memory module support|^DDR5 XMP & EXPO Support$', s, re.I):
                statements.append(s)
    elif group == 'ram':
        if kind == 'pdf':
            if brand not in ('kingston', 'apacer', 'team', 'goodram', 'lexar') or not exact.search(text):
                return None
            if brand == 'kingston' and not exact.search(text[:600]):
                return None
            if brand == 'kingston':
                statements.extend(s for s in lines if re.search(r'Intel\s+Extreme Memory Profiles?\s*\(Intel XMP\)\s*[23]\.0', s, re.I))
            if brand == 'team':
                spec_rows = [s for s in lines if re.match(r'^Profile\s+', s, re.I)]
                if spec_rows and all(re.fullmatch(r'Profile\s+Intel XMP 3.0 / AMD EXPO', s, re.I) for s in spec_rows):
                    statements.extend(spec_rows[:1])
                low = re.search(r'8000\s*MHz↓\s*Intel XMP 3.0 / AMD EXPO', text, re.I)
                high = re.search(r'8200\s*MHz↑\s*Intel XMP 3.0', text, re.I)
                if low and high:
                    statements.append('Intel XMP 3.0')
                    # Printed speed groups may span rows. Both neighbouring speed
                    # labels must be in the same bin as the exact SKU's row.
                    for pos, line in enumerate(lines):
                        if exact.search(line):
                            labels = [(i, int(v[1])) for i, item in enumerate(lines)
                                      if (v := re.search(r'DDR5-(\d{4,5})\s*[（(]PC5', item))]
                            before = [n for i, n in labels if i <= pos]
                            after = [n for i, n in labels if i >= pos]
                            if before and after and max(before[-1], after[0]) <= 8000:
                                statements.append(low[0])
            for s in lines:
                if len(s) > 350 or re.search(r'\b(?:if|may|vary|some|only|depending|not)\b|[↑↓]', s, re.I):
                    continue
                if re.search(r'(?:supports?|compatible with|compatibility for|equipped with|certified (?:for|by)) (?:both )?(?:Intel|AMD|XMP|EXPO)|(?:XMP|EXPO) Profile #|\bIntel XMP 3\.0 Support\b', s, re.I):
                    # For mixed-speed tables the feature can depend on the exact bin.
                    if brand == 'team' and re.search(r'\d+\s*MHz[↑↓]', text, re.I):
                        continue
                    statements.append(s)
        elif brand == 'corsair':
            path = unquote(urlsplit(url).path).lower().split('/')
            if article.lower() in path:
                for i, line in enumerate(lines[:-1]):
                    if line.casefold() in ('performance profile', 'profil de performance', 'perfil de rendimiento', 'perfil de desempenho'):
                        statements.append(lines[i + 1])
                if not statements and re.search(r'AMD EXPO.{0,12}Intel XMP', title, re.I):
                    statements.append('AMD EXPO & Intel XMP')
            elif 'introducing-corsair-xmp-and-expo-compatible-dual-profiles' in path:
                table = text.partition('Here’s a complete list of memory kits that support both Intel XMP and AMD EXPO')[2]
                table = table.partition('\nAMD EXPO and Intel XMP DRAM')[0]
                if any(line.strip().casefold() == article.casefold() for line in table.splitlines()):
                    statements.append(f'{article}: Intel XMP and AMD EXPO')
        elif brand == 'lexar' and any(line.casefold() == article.casefold() for line in lines):
            statements.extend(line for line in lines if re.fullmatch(
                r'Supports? (?:Intel )?XMP 3\.0\s*(?:&|and)\s*(?:AMD )?EXPO', line, re.I))
        elif brand == 'g.skill' and exact.search(title):
            for i, line in enumerate(lines[:-1]):
                if line in ('Features', 'OC Profile Support'):
                    statements.append(lines[i + 1])
                if line in ('XMP 2.0 Support', 'Dual OC Profile: Intel XMP 3.0 and AMD EXPO'):
                    statements.append(line)
    found = set()
    quotes = []
    for s in statements:
        profiles = set()
        if re.search(r'\bEXPO\b', s, re.I):
            profiles.add('EXPO')
        match = re.search(r'\bXMP(?:\)?\s*([23]\.0)x?)?\b', s, re.I)
        if match:
            profiles.add('XMP' + (' ' + match[1] if match[1] else ''))
        if profiles - found:
            quotes.append(s.strip())
        found.update(profiles)
    if found & {'XMP 2.0', 'XMP 3.0'}:
        found.discard('XMP')
    if found:
        return dict(profiles=sorted(found), url=url, evidence=quotes)
