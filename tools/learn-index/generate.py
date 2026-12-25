#!/usr/bin/env python3
"""Generate scripts/learn-index.json, the shared Ask CD + Learn index.

Sources are repo-owned and deterministic: the curated Ask seed, blog search
index, sitemap, Snapshot filenames, and drill pool. Run after content changes;
the blog workflow runs it automatically when blog posts change.
"""
import json, re, sys
from collections import Counter
from html import unescape
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'scripts/learn-index.json'
TOPICS=['Focus','Exposure','Lighting','Composition','Portraits','Landscape','Street','Sports/Wildlife','Video','Audio','Editing','Business','Gear','Workflow']
KEYWORDS={
 'Focus':['focus','autofocus','blur','blurry','sharp','eye af','tracking','servo','depth of field'],
 'Exposure':['exposure','aperture','shutter','iso','histogram','metering','white balance','orange','low light','lowlight'],
 'Lighting':['lighting','light','flash','strobe','softbox','window','golden hour','shadow'],
 'Composition':['composition','framing','leading lines','rule of thirds','crop','background'],
 'Portraits':['portrait','headshot','face','people','wedding','family'],
 'Landscape':['landscape','mountain','seascape','nature','travel'],
 'Street':['street','city','urban','documentary'],
 'Sports/Wildlife':['sports','wildlife','bird','animal','action','motorsport'],
 'Video':['video','movie','frame rate','cinema','reel'],
 'Audio':['audio','sound','microphone','voice'],
 'Editing':['edit','editing','lightroom','grade','color','raw','darkroom','finish'],
 'Business':['business','client','pricing','price','charge','booking','copyright','listing','real estate','earn','money'],
 'Gear':['camera','lens','gear','setup','settings','buttons','card','battery','firmware'],
 'Workflow':['workflow','backup','organize','delivery','gallery','tether','file']}
DISPLAY={'lesson':'Camera Select','article':'Article','protocol':'Protocol','manual':'Field Manual','manual-chapter':'Field Manual','manual-lesson':'Field Manual','snapshot':'Snapshot','practice':'Practice','tool':'Tool','product':'Product','signal-source':'Signal'}
LEADS={'lesson':'Field Manual No. 01 (full camera-craft course)','article':'Ask CD checked answer','protocol':'Field Manual lesson','manual':'Camera Select exact-camera setup','manual-chapter':'Camera Select exact-camera setup','manual-lesson':'Protocol quick procedure','snapshot':'Camera Select exact-camera setup','practice':'Arena tonight','tool':'Learn search','product':'Field Manual lesson'}
def load_js_array(path):
    s=path.read_text(); return json.loads(s[s.index('['):s.rindex(']')+1])
def classify(text, fallback='Workflow'):
    t=' '+re.sub(r'[^a-z0-9]+',' ',text.lower())+' '
    scores=[]
    for topic,words in KEYWORDS.items():
        score=sum(3 if ' '+w+' ' in t else 1 if w in t else 0 for w in words)
        if score:scores.append((score,topic))
    return [x[1] for x in sorted(scores,reverse=True)[:3]] or [fallback]
def norm_topics(item):
    raw=item.get('topics') or []
    found=[]
    for topic in TOPICS:
        if any(topic.lower()==str(x).lower() for x in raw):found.append(topic)
    if not found:
        found=classify(' '.join([item.get('title',''),item.get('shortAnswer','')]+[str(x) for x in raw]))
    return found[:3]
def clean(item):
    x=dict(item)
    x['synonyms']=sorted(set(str(v) for v in (x.get('topics') or []) if str(v) not in TOPICS))
    x['topics']=norm_topics(x)
    x['displayType']=DISPLAY.get(x.get('type'),str(x.get('type','Learn')).title())
    x.setdefault('questions',[]); x.setdefault('shortAnswer',''); x.setdefault('level','beginner')
    x.setdefault('access','free'); x.setdefault('brand',''); x.setdefault('model','')
    x.setdefault('status','tagged'); x.setdefault('source','Cameras Decoded library')
    if not x.get('leadsTo'):x['leadsTo']=LEADS.get(x.get('type'),'Learn search')
    return x
items=[]; by_url={}; by_id={}
def add(item,replace=False):
    x=clean(item); url=x.get('url','')
    old=by_url.get(url) if url and x.get('type') in ('article','lesson','snapshot','protocol') else None
    if old and not replace:
        # curated seed wins; fill only missing descriptive fields
        for k in ('img','date','section'):
            if not old.get(k) and x.get(k):old[k]=x[k]
        return old
    if old and replace:items.remove(old)
    if x['id'] in by_id:x['id']=x['id']+'-'+str(len(items))
    items.append(x);by_id[x['id']]=x
    if url and x.get('type') in ('article','lesson','snapshot','protocol'):by_url[url]=x
    return x
# Curated Ask seed: verified lessons/protocols/manuals/articles/tools/products.
for item in load_js_array(ROOT/'scripts/ask-cd-index.js'):add(item)
# Current blog: every article, preserving curated records where present.
blog=json.loads((ROOT/'blog/search-index.json').read_text())
for a in blog['articles']:
    add({'id':'blog-'+a['slug'],'type':'article','title':a['title'],'questions':[a['title']],
      'shortAnswer':a.get('excerpt',''),'url':a['url'],'access':'free','level':'intermediate',
      'topics':classify(a['title']+' '+a.get('excerpt','')+' '+a.get('section','')),
      'status':'tagged','source':'Cameras Decoded blog','date':a.get('date',''),'section':a.get('section',''),
      'img':'/blog-images/'+a['slug']+'.jpg'})
# Snapshots from sitemap-backed files; filename encodes camera/scene/light.
sitemap=(ROOT/'sitemap.xml').read_text(); urls=re.findall(r'<loc>https://camerasdecoded\.com(/[^<]*)</loc>',sitemap)
brand_map={'sony':'Sony','canon':'Canon','nikon':'Nikon','fujifilm':'Fujifilm','lumix':'Lumix'}
for url in urls:
    m=re.match(r'/snapshot-library/([a-z]+)-(.+?)-(portrait|event|real-estate|sports|landscape|street)-(.+)\.html$',url)
    if not m:continue
    brand,model,scene,light=m.groups(); model_name=model.replace('-',' ').upper().replace('A7IV','a7 IV').replace('R6II','R6 II').replace('X T5','X-T5')
    title=f"{brand_map.get(brand,brand.title())} {model_name} · {scene.replace('-',' ').title()} · {light.replace('-',' ').title()}"
    topic={'portrait':'Portraits','event':'Portraits','real-estate':'Business','sports':'Sports/Wildlife','landscape':'Landscape','street':'Street'}[scene]
    add({'id':'snapshot-'+Path(url).stem,'type':'snapshot','title':title,
      'questions':[f"What settings for {scene.replace('-',' ')} in {light.replace('-',' ')} light on {brand} {model_name}?"],
      'shortAnswer':'Exact starting settings for this camera, scene, and light — mode, shutter, aperture, ISO ceiling, and focus.',
      'url':url,'access':'free','level':'beginner','brand':brand_map.get(brand,brand.title()),'model':model_name,
      'topics':[topic,'Exposure'],'status':'tagged','source':'Snapshot Library','img':''})
# Manual lesson records known from public lesson IDs; chapter records remain seed.
lessons=[('ch01-welcome','Welcome','Workflow','free'),('ch02-whats-in-the-box',"What's in the Box",'Gear','free'),
('ch02-camera-settings','Camera Settings','Gear','free'),('ch02-quick-reference','Quick Reference','Workflow','free'),
('ch03-mode-dial','Mode Dial','Exposure','free'),('ch03-exposure','Exposure Triangle','Exposure','free'),
('ch03-focus','Focus Demystified','Focus','free'),('ch04-photography-basics','Photography Basics','Composition','pro'),
('ch04-creative-looks','Creative Looks','Editing','pro'),('ch04-picture-profiles','Picture Profiles','Video','pro'),
('ch04-lowlight','Lowlight','Exposure','pro'),('ch04-videography-basics','Videography Basics','Video','pro')]
for lid,title,topic,access in lessons:
    add({'id':'fm01-'+lid,'type':'manual-lesson','title':title+' — Field Manual No. 01','questions':[title],
      'shortAnswer':'Field Manual No. 01 lesson.','url':'/field-manual.html?manual=field-manual&lesson='+lid,
      'access':access,'level':'beginner','topics':[topic],'status':'tagged','source':'Field Manual No. 01','img':'/images/fm-chapters/fm-ch3.jpg' if lid.startswith('ch03') else ''})
# Daily Drill pool + practice doors.
drill_src=(ROOT/'scripts/drills.js').read_text()
drills=[{'t':a,'q':b,'ok':c} for a,b,c in re.findall(r'\{ t: "(.*?)",\s*q: "(.*?)",.*?ok: "(.*?)"',drill_src,re.S)]
for i,d in enumerate(drills,1):
    add({'id':f'daily-drill-{i:02d}','type':'practice','title':'Daily Drill: '+d['t'],'questions':[d['q']],
      'shortAnswer':d.get('ok',''),'url':'/arcade.html','access':'free','level':'beginner',
      'topics':classify(d['t']+' '+d['q']),'status':'tagged','source':'Daily Drill pool','img':''})
for pid,title,url,topic,answer in [
 ('practice-darkroom','The Darkroom — skill tree','/darkroom.html','Editing','Hands-on editing and skill-tree practice.'),
 ('practice-arcade','Game Arcade','/arcade.html','Workflow','Play drills and earn XP.'),
 ('practice-quiz','Quiz Arena','/quiz-full.html','Workflow','Test what you know against the clock.'),
 ('practice-challenge',"Today's challenge",'/challenge.html','Workflow','Shoot tonight’s brief and enter before 7:00 PM CST.'),
 ('practice-lighting-lab','Lighting Lab','/lighting-lab.html','Lighting','Plot your light before you shoot.')]:
    add({'id':pid,'type':'practice','title':title,'questions':[title],'shortAnswer':answer,'url':url,
      'access':'free','level':'beginner','topics':[topic],'status':'tagged','source':'Cameras Decoded Practice','img':''})
# Validation: controlled topics, required fields, duplicates, sitemap coverage.
errors=[]; seen=set()
for x in items:
    if x['id'] in seen:errors.append('duplicate id '+x['id'])
    seen.add(x['id'])
    if any(t not in TOPICS for t in x['topics']):errors.append('off-vocabulary topic '+x['id'])
    if x['type']!='signal-source' and not x.get('leadsTo'):errors.append('empty leadsTo '+x['id'])
    if not x.get('url'):errors.append('missing url '+x['id'])
indexed={x['url'].split('?')[0] for x in items}
for url in urls:
    if re.match(r'/(blog|camera-select|snapshot-library)/.+\.html$',url) and url not in indexed:
        errors.append('sitemap URL missing from learn index '+url)
if errors:
    print('\n'.join(errors[:80]),file=sys.stderr);sys.exit(1)
payload={'generatedBy':'tools/learn-index/generate.py','topics':TOPICS,'count':len(items),'items':items}
OUT.write_text(json.dumps(payload,ensure_ascii=False,separators=(',',':')))
print('learn-index',len(items),'items')
print('by type',dict(Counter(x['displayType'] for x in items)))
print('by access',dict(Counter(x['access'] for x in items)))
print('by status',dict(Counter(x['status'] for x in items)))
print('by topic',dict(Counter(t for x in items for t in x['topics'])))
