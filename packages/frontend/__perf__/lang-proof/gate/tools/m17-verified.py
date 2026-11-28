# verified.py <gate-tag> [render-ok.json]: verified files of an integration run (main's definition):
# every suite that imports the file passes; a file no passing-baseline suite imports needs a
# matching render case instead.
import json,os,re,subprocess,sys
L='/home/nate/.local/share/bloom-lang/m17'; FE='/home/nate/Oxy/Mention/.worktrees/bloom-lang-postitem/packages/frontend'
tag=sys.argv[1]; files=[l.strip() for l in open(f'{L}/list{tag[1:]}.txt') if l.strip()]
d=json.load(open(f'{L}/jest-{tag}.json')); base=json.load(open(f'{L}/jest-base-keep.json'))
status={r['name'].split('packages/frontend/')[1]:r['status'] for r in d['testResults']}
bstatus={r['name'].split('packages/frontend/')[1]:r['status'] for r in base['testResults']}
src={t:subprocess.run(['git','show','HEAD:packages/frontend/'+t],cwd=FE,capture_output=True,text=True).stdout for t in status}
render=set(json.load(open(sys.argv[2]))) if len(sys.argv)>2 else set()
out={'by_suites':[],'by_render':[],'failing':[],'untested':[]}
for f in files:
    m=re.sub(r'\.(tsx|ts)$','',f); users=[]
    for t,s in src.items():
        td=os.path.dirname(t)
        for spec in re.findall(r"""(?:from|require\(|mock\(|requireActual(?:<[^>]*>)?\()\s*['"]([^'"]+)['"]""",s):
            p=spec[2:] if spec.startswith('@/') else (os.path.normpath(os.path.join(td,spec)) if spec.startswith('.') else None)
            if p and re.sub(r'\.(bloom|tsx|ts)$','',p) in (m, m+'/index'): users.append(t); break
    users=[u for u in users if bstatus.get(u)=='passed']
    if users: out['by_suites' if all(status.get(u)=='passed' for u in users) else 'failing'].append(f)
    else: out['by_render' if f in render else 'untested'].append(f)
print(f"written {len(files)}: verified {len(out['by_suites'])+len(out['by_render'])} ({len(out['by_suites'])} by their suites, {len(out['by_render'])} by render cases); {len(out['failing'])} imported by a failing suite; {len(out['untested'])} untested")
json.dump(out,open(f'{L}/verified-{tag}.json','w'),indent=1)
