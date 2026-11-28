# blockers.py <tag>: for each failing suite, the written files it blocks (files whose failing importers are only it), and per-file blockers.
import json,os,re,subprocess,sys,collections
L='/home/nate/.local/share/bloom-lang/m17'; FE='/home/nate/Oxy/Mention/.worktrees/bloom-lang-postitem/packages/frontend'
tag=sys.argv[1]; files=[l.strip() for l in open(f'{L}/list{tag[1:]}.txt') if l.strip()]
d=json.load(open(f'{L}/jest-{tag}.json')); base=json.load(open(f'{L}/jest-base-keep.json'))
status={r['name'].split('packages/frontend/')[1]:r['status'] for r in d['testResults']}
bstatus={r['name'].split('packages/frontend/')[1]:r['status'] for r in base['testResults']}
src={t:subprocess.run(['git','show','HEAD:packages/frontend/'+t],cwd=FE,capture_output=True,text=True).stdout for t in status}
by=collections.defaultdict(list); multi=[]
for f in files:
    m=re.sub(r'\.(tsx|ts)$','',f); users=[]
    for t,s in src.items():
        td=os.path.dirname(t)
        for spec in re.findall(r"""(?:from|require\(|mock\(|requireActual(?:<[^>]*>)?\()\s*['"]([^'"]+)['"]""",s):
            p=spec[2:] if spec.startswith('@/') else (os.path.normpath(os.path.join(td,spec)) if spec.startswith('.') else None)
            if p and re.sub(r'\.(bloom|tsx|ts)$','',p) in (m, m+'/index'): users.append(t); break
    users=[u for u in users if bstatus.get(u)=='passed']
    bad=[u for u in users if status.get(u)!='passed']
    if len(bad)==1: by[bad[0]].append(f)
    elif len(bad)>1: multi.append((f,bad))
for k,v in sorted(by.items(),key=lambda x:-len(x[1])): print(len(v),k,'|',', '.join(os.path.basename(x) for x in v))
print('-- blocked by several:')
for f,b in multi: print(' ',f,'|',', '.join(os.path.basename(x) for x in b))
