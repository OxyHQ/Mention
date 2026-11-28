# compare.py <tag>: the integration run against the TS baseline: suites, new failures, and verified files.
import json,sys,re,os
L='/home/nate/.local/share/bloom-lang/m17'
def res(t):
    d=json.load(open(f'{L}/jest-{t}.json'))
    return d,{r['name'].split('packages/frontend/')[1]:r for r in d['testResults']}
_,b=res('base-keep'); d,a=res(sys.argv[1])
bad=lambda r: r['status']!='passed'
new=sorted(k for k,r in a.items() if bad(r) and not bad(b.get(k,{'status':'passed'})))
print(f"suites {d['numPassedTestSuites']}/{d['numTotalTestSuites']} (baseline 520/525); new failures {len(new)}")
for k in new:
    r=a[k]; m=re.sub(r'\x1b\[[0-9;]*m','',(r.get('message') or ''))
    f=[x['fullName'] for x in r['assertionResults'] if x['status']=='failed']
    print(' ', k, len(f), (f[0][:90] if f else m.strip().split('\n')[0][:160]))
json.dump(new,open(f'{L}/new-{sys.argv[1]}.json','w'))
