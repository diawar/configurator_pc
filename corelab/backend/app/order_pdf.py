"""Branded, paginated quote sheets from the immutable confirmed order snapshot."""
from decimal import Decimal
from datetime import datetime, timezone, timedelta
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import SimpleDocTemplate, Paragraph, Table, TableStyle, Spacer, KeepTogether, PageBreak

from .app_brand import APP_NAME

FONT_DIR=Path(__file__).parent/'assets'
for name,file in [('CoreLab','DejaVuSans.ttf'),('CoreLabBold','DejaVuSans-Bold.ttf')]:
    if name not in pdfmetrics.getRegisteredFontNames(): pdfmetrics.registerFont(TTFont(name,str(FONT_DIR/file)))
LOCAL=timezone(timedelta(hours=5))
OVER_WAREHOUSE_ADDRESSES = {
    'PAV': 'г. Павлодар, ул. Желтоксан, 7 (бывшая Володарского)',
    'ALP': 'г. Алматы, проспект Абылай хана, 7 (вход со стороны ул. Тузова)',
    'AS': 'г. Астана, проспект Республики, 72 (со стороны Республики)',
}
def date(value,clock=False):
    if not value:return 'Не указан'
    try:
        d=datetime.fromisoformat(str(value).replace('Z','+00:00'))
        if clock:
            if d.tzinfo is None:d=d.replace(tzinfo=timezone.utc)
            d=d.astimezone(LOCAL)
        return d.strftime('%d.%m.%Y %H:%M' if clock else '%d.%m.%Y')
    except ValueError:return 'Не указан'
def money(n):
    value = Decimal(str(n))
    whole, fraction = f'{value:,.2f}'.split('.')
    return whole.replace(',', ' ') + (',' + fraction if fraction != '00' else '') + ' ₸'

# Older orders retain the catalogue order in their immutable snapshots.
def ordered_parts(parts):
    categories = ['Процессоры', 'Кулеры для процессоров', 'Системы водяного / жидкостного охлаждения (СЖО)',
                  'Материнские платы', 'Оперативная память', 'Твердотельные диски (SSD)', 'Жесткие диски 3.5" (для ПК)',
                  'Видеокарты', 'Блоки питания', 'Корпуса', 'Охлаждение для корпусов ПК']
    rank = {category: i for i, category in enumerate(categories)}
    return sorted(parts, key=lambda part: rank.get(part.get('category'), len(rank)))

def render_order_pdf(row,organization,*,customer=None,resume_link=None,calculation_only=False):
    s=row.snapshot;branch=s['pickupBranch']
    operations = getattr(organization, 'operations', None) or {}
    branch_addresses = {
        branch['code']: branch['address']
        for branch in operations.get('branches', [])
        if branch.get('kind', 'branch') == 'branch' and branch.get('active', True)
        and branch.get('code') and branch.get('address')
    }
    reference=(f'Расчёт №{row.id:06d}' if calculation_only else f'Заявка №{row.id:06d}') if row.id else 'Расчёт без заявки'
    accent=colors.HexColor(organization.primary_color or '#4f46e5');ink=colors.HexColor('#17223b');muted=colors.HexColor('#64748b')
    styles=getSampleStyleSheet()
    styles.add(ParagraphStyle('BodyRU',fontName='CoreLab',fontSize=9,leading=14,textColor=ink,spaceAfter=8))
    styles.add(ParagraphStyle('SmallRU',parent=styles['BodyRU'],fontSize=7.5,leading=11,textColor=muted,spaceAfter=0))
    styles.add(ParagraphStyle('ContactRU',parent=styles['BodyRU'],fontSize=8.5,leading=11,spaceAfter=0))
    styles.add(ParagraphStyle('PartRU',parent=styles['BodyRU'],spaceAfter=2))
    styles.add(ParagraphStyle('ScheduleRU',parent=styles['BodyRU'],spaceAfter=4))
    styles.add(ParagraphStyle('BenefitRU',parent=styles['BodyRU'],leading=12,spaceAfter=3))
    styles.add(ParagraphStyle('BoldRU',parent=styles['BodyRU'],fontName='CoreLabBold'))
    styles.add(ParagraphStyle('TitleRU',parent=styles['BodyRU'],fontName='CoreLabBold',fontSize=22,leading=29,spaceAfter=7))
    styles.add(ParagraphStyle('SectionRU',parent=styles['BodyRU'],fontName='CoreLabBold',fontSize=11,leading=16,spaceBefore=10,keepWithNext=True))
    styles.add(ParagraphStyle('RightRU',parent=styles['BodyRU'],alignment=TA_RIGHT))
    if resume_link:
        styles.add(ParagraphStyle('ResumeHeadingRU',parent=styles['BoldRU'],spaceBefore=5,spaceAfter=3,leading=12))
        url_width = pdfmetrics.stringWidth(resume_link, 'CoreLab', 7.5)
        link_font_size = max(6, min(7.5, 500 * 7.5 / url_width))
        styles.add(ParagraphStyle('ResumeLinkRU',parent=styles['SmallRU'],fontSize=link_font_size,leading=10))
    P=lambda v,style='BodyRU':Paragraph(escape(str(v)),styles[style])
    stream=BytesIO();doc=SimpleDocTemplate(stream,pagesize=(595.28,841.89),leftMargin=40,rightMargin=40,topMargin=106 if resume_link else 112,bottomMargin=55,title=f'{APP_NAME} - сборка ПК - заявка {row.id}',author=APP_NAME)
    def page(canvas,document):
        canvas.saveState();canvas.setFillColor(accent);canvas.rect(0,827,595.28,15,fill=1,stroke=0)
        x=40
        if organization.logo_data:
            try:canvas.drawImage(ImageReader(BytesIO(organization.logo_data)),40,759,width=38,height=38,preserveAspectRatio=True,anchor='c',mask='auto');x=90
            except Exception:pass
        canvas.setFillColor(ink);font_size=15
        while font_size>9 and pdfmetrics.stringWidth(APP_NAME,'CoreLabBold',font_size)>310:font_size-=.5
        canvas.setFont('CoreLabBold',font_size);canvas.drawString(x,786,APP_NAME)
        canvas.setFont('CoreLab',8);canvas.setFillColor(muted);canvas.drawString(x,769,'ПЕРСОНАЛЬНЫЙ ПОДБОР КОМПЬЮТЕРА')
        canvas.setFont('CoreLabBold',8);canvas.drawRightString(555,786,('ОБРАЗЕЦ | ' if s.get('sample') else '')+'КОНФИГУРАЦИЯ ПК')
        if ((row.snapshot.get('clubPricing') or {}).get('promotion') or {}).get('theme') == 'new_year':
            canvas.setFillColor(colors.HexColor('#154d40'))
            canvas.rect(0, 827, 595.28, 15, fill=1, stroke=0)
            for i in range(25):
                canvas.setFillColor(colors.HexColor(('#ffaf48', '#fff1cd', '#f56545')[i % 3]))
                canvas.circle(46 + 21*i, 834 + 2*(i % 3 - 1), 2.2, fill=1, stroke=0)
            canvas.setFillColor(colors.HexColor('#154d40'))
            canvas.drawRightString(555, 769, 'С НОВЫМ ГОДОМ!')
        canvas.setStrokeColor(colors.HexColor('#e2e8f0'));canvas.line(40,749,555,749);canvas.line(40,42,555,42)
        canvas.setFont('CoreLab',7);canvas.drawString(40,28,f'{APP_NAME} | {reference}');canvas.drawRightString(555,28,f'{document.page}')
        canvas.restoreState()
    story=[]
    offers=getattr(row,'offers',[row.snapshot]) if not row.id else [row.snapshot]
    for index,s in enumerate(offers,1):
        branch=s['pickupBranch']
        memory_tradeoff=s.get('memoryTradeoff')
        if index>1:story.append(PageBreak())
        story += [P(f'Вариант {index} из {len(offers)}' if len(offers)>1 else 'Ваш будущий компьютер','TitleRU'),P(f'{reference} | {s["city"]}','SmallRU')]
        if customer:
            story.append(P(f'Клиент: {customer["name"]} · {customer["contact"]}', 'ContactRU'))
        story.append(Spacer(1, 7 if customer or memory_tradeoff else 15))
        calculated=s.get('calculatedAt') or s.get('createdAt')
        validity=Table([[P('ДАТА РАСЧЁТА','SmallRU'),P('ЦЕНА ДЕЙСТВИТЕЛЬНА ДО','SmallRU')],
                        [P(date(calculated,True),'BoldRU'),P(date(s.get('expiresAt'),True),'BoldRU')]],colWidths=[257,257])
        validity.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,-1),colors.HexColor('#eef2ff')),('BOX',(0,0),(-1,-1),.7,accent),('LEFTPADDING',(0,0),(-1,-1),12),('TOPPADDING',(0,0),(-1,0),10),('BOTTOMPADDING',(0,1),(-1,1),8)]))
        story += [validity,P('Время Алматы (UTC+5). После указанного срока цена и наличие требуют новой проверки.','SmallRU')]
        if resume_link:
            caption = P(f'Ссылка для оформления в {APP_NAME}','ResumeHeadingRU')
            link = Paragraph(f'<link href={quoteattr(resume_link)} color="#894207">{escape(resume_link)}</link>', styles['ResumeLinkRU'])
            story.append(KeepTogether([caption, link]))
        story += [P('Комплектация','SectionRU')]
        headers=['№','Артикул','Комплектующая','Кол.','Сумма, ₸']
        data=[[P(x,'SmallRU') for x in headers]]
        for i,p in enumerate(ordered_parts(s['parts']),1):
            name=P(p['name'],'PartRU');amount=P(money(p['price']),'RightRU')
            if p.get('installedFans'):
                name=[name,P(f'Штатные вентиляторы: {p["installedFans"]}','SmallRU')]
            data.append([P(i),P(p['skuOver'],'SmallRU'),name,P(p['quantity']),amount])
        table=Table(data,colWidths=[22,62,305,35,90],repeatRows=1,hAlign='LEFT')
        table.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),colors.HexColor('#f1f5f9')),('VALIGN',(0,0),(-1,-1),'TOP'),('LEFTPADDING',(0,0),(-1,-1),7),('RIGHTPADDING',(0,0),(-1,-1),7),('TOPPADDING',(0,0),(-1,-1),4 if memory_tradeoff else 5),('BOTTOMPADDING',(0,0),(-1,-1),3 if memory_tradeoff else 4),('LINEBELOW',(0,0),(-1,0),.7,colors.HexColor('#cbd5e1')),('LINEBELOW',(0,1),(-1,-1),.3,colors.HexColor('#e2e8f0'))]))
        story.append(table)
        total=Table([[P('Сборка компьютера','BodyRU'),P('Бесплатно','RightRU')],[P('ИТОГО','BoldRU'),P(money(s['total']),'RightRU')]],colWidths=[350,164])
        total.setStyle(TableStyle([('BACKGROUND',(0,1),(-1,1),colors.HexColor('#eef2ff')),('TOPPADDING',(0,0),(-1,-1),8),('BOTTOMPADDING',(0,0),(-1,-1),6)]))
        totals = [Spacer(1, 8), total]
        club = s.get('clubPricing')
        if club:
            club_label = f'Клубная цена (при оплате сразу): {money(club["total"])}'
            discount = club.get('discount')
            promo = club.get("promotion")
            if discount and not promo:
                club_label += f' · скидка {discount["percent"]} · экономия {money(discount["amount"])}'
            totals.extend([Spacer(1, 5), P(club_label, 'BoldRU')])
            if promo:
                from .organization_operations import promotion_deadline_text
                label = (f'{promo["name"]} · −{promo["percent"]}% от клубной цены до {promotion_deadline_text(promo)}. '
                         f'Без акции {money(promo["base"])}. Скидка уже учтена в клубной цене.')
                totals.append(P(label, 'BodyRU'))
        story.append(KeepTogether(totals))
        if memory_tradeoff:
            text = memory_tradeoff.translate(str.maketrans({'‑': '-', '–': '-', '—': '-'}))
            story.append(KeepTogether([P('Преимущества этой сборки','SectionRU'),P(text,'BenefitRU')]))
        destination = s.get('deliveryCity')
        intercity = s.get('intercityDelivery') is True or bool(destination)
        story.append(P('Сборка и доставка' if intercity else 'Сроки получения','SectionRU'))
        transfer_days = s.get("maxTransferBusinessDays", 0)
        assembly_days = s.get("assemblyBusinessDays", 2)
        ready_date = branch.get("readyDate") or s.get("readyDate")
        if transfer_days == 0:
            delivery = 'Комплектующие в наличии.'
        elif s.get('arrivalDate'):
            delivery = f'Комплектующие: до {date(s["arrivalDate"])}'
        else:
            delivery = f'Перемещение комплектующих: до {transfer_days} раб. дн.'
        if assembly_days == 0 or s.get("sameDayAssembly") is True:
            if ready_date == datetime.now(LOCAL).date().isoformat() or not ready_date and transfer_days == 0:
                assembly = 'Сборка: сегодня.'
            elif ready_date and transfer_days == 0:
                assembly = f'Сборка: {date(ready_date)}.'
            else:
                assembly = 'Сборка в день поступления комплектующих.'
        else:
            assembly = f'Сборка: до {assembly_days} раб. дн. после поступления комплектующих.'
        ready_label = 'Готовность к отправке' if intercity else 'Готовность к выдаче'
        address_label = 'Адрес сборки' if intercity else 'Адрес получения'
        code = branch.get('code', '')
        address = (branch.get('address') or '').strip() or branch_addresses.get(code)
        if not address and getattr(organization, 'id', None) == 1:
            address = OVER_WAREHOUSE_ADDRESSES.get(code.upper().removeprefix('OVER_'))
        story += [P(delivery,'ScheduleRU'),P(assembly,'ScheduleRU'),P(f'{ready_label}: {date(branch.get("readyDate") or s.get("readyDate"))}','BoldRU'),P(f'{address_label}: {address or "уточняется"}','ScheduleRU')]
        if intercity:
            if destination:
                story.append(P(f'Город доставки: {destination}','ScheduleRU'))
            story.append(P(s.get('deliveryTerms') or 'Срок и стоимость доставки согласует продавец.','ScheduleRU'))
        if s.get('checkoutUrl') or calculation_only and resume_link:
            story.append(P('Способ оплаты выбирается на сайте OVER.','ScheduleRU'))
        elif row.payment_method:
            story.append(P(f'Выбранный способ оплаты: {row.payment_method}','ScheduleRU'))
        story += [Spacer(1,4),P(('Состав, цена и срок зафиксированы при оформлении заявки. ' if row.id and not calculation_only else '')+'Выбор способа оплаты не подтверждает поступление денег. Лицензии ПО и дополнительные услуги в расчёт не включены, если не указаны отдельными позициями.','SmallRU')]
    doc.build(story,onFirstPage=page,onLaterPages=page)
    return stream.getvalue()
