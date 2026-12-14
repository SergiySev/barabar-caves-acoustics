import sys,os,warnings,json,numpy as np
warnings.filterwarnings('ignore')
sys.path.insert(0,os.path.dirname(__file__))
from load import *; import modes
root=sys.argv[1]; h=float(sys.argv[2]) if len(sys.argv)>2 else 0.1
RUNS=[
 # name, model, roi closed, seed, blockers, open: (roi change idx,value,(axis,side))
 ('Sudama main room only','sudama',[-6.8,3.9,-0.2,4.5,-1.75,4.7],(0,1.5,1.5),[[3.55,3.9,-0.2,4.5,0.5,2.6]],(4,-3.45,(2,'min'))),
 ('Sudama main + round room','sudama',[-6.8,10.4,-0.2,4.5,-1.75,4.7],(0,1.5,1.5),[],(4,-3.45,(2,'min'))),
 ('Karan Chopar','karan-chopar',[-5.3,5.3,0.0,3.9,-0.95,3.75],(0,1.5,1.5),[],(4,-2.2,(2,'min'))),
 ('Gopika','gopika',[-0.3,5.95,0.5,4.1,-6.9,7.15],(2.8,2.0,0.0),[],(0,-1.45,(0,'min'))),
 ('Nagarjuni A (rect., porch)','vapiyaka-vadathika',[0.7,6.25,-0.1,2.6,2.3,6.05],(3.5,1.0,4.2),[],(0,-0.3,(0,'min'))),
 ('Nagarjuni B (round end)','vapiyaka-vadathika',[1.5,5.7,1.3,4.1,-8.5,-3.1],(3.6,2.5,-5.5),[],(5,-2.0,(2,'max'))),
]
out={}
for name,model,roi,seed,bl,op in RUNS:
    V,F=load(root,model); Vr=np.load(os.path.join(root,model,'V_rot.npy'))
    res={}
    for door in ('closed','open'):
        r=list(roi); of=None
        if door=='open': r[op[0]]=op[1]; of=op[2]
        fluid,loose,dirich,touch=modes.chamber(Vr,F,r,seed,h,bl,of)
        fs=[]
        for lab,m in (('tight',fluid),('loose',loose)):
            f,vol=modes.solve(m,h,dirich,k=12); fs.append(f); 
            if lab=='tight': vt=vol
            else: vl=vol
        f=(fs[0]+fs[1])/2
        res[door]=dict(f=[round(float(x),2) for x in f],spread=[round(float(x),2) for x in np.abs(fs[0]-fs[1])/2],vol=round((vt+vl)/2,1),touch=round(float(touch),2))
        print(f"{name:28s} door {door:6s} vol={ (vt+vl)/2:6.1f} m3 leak-face={touch:5.2f} m2  f[Hz]=", ' '.join(f"{x:5.1f}" for x in f[:11]),flush=True)
    out[name]=res
json.dump(out,open(os.path.join(root,f'modes_h{h}.json'),'w'),indent=1)
