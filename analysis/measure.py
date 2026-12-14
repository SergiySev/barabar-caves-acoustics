import sys,numpy as np,os
sys.path.insert(0,os.path.dirname(__file__))
from load import *; from cfg import CH
root=sys.argv[1]
ax={'x':0,'y':1,'z':2}
rng=np.random.default_rng(0)
def sample(V,F,dens=3000):
    a,b,c=V[F[:,0]],V[F[:,1]],V[F[:,2]]
    n=np.cross(b-a,c-a); A=np.linalg.norm(n,axis=1)/2; nn=n/np.maximum(2*A[:,None],1e-12)
    k=rng.poisson(A*dens); idx=np.repeat(np.arange(len(F)),k)
    u=rng.random(len(idx)); v=rng.random(len(idx)); m=u+v>1; u[m]=1-u[m]; v[m]=1-v[m]
    P=a[idx]+u[:,None]*(b[idx]-a[idx])+v[:,None]*(c[idx]-a[idx])
    return P,nn[idx]
for name,c in CH.items():
    V,F=load(root,c['model']); V=np.load(os.path.join(root,c['model'],'V_rot.npy'))
    P,N=sample(V,F); r=c['roi']
    m=(P[:,0]>r[0])&(P[:,0]<r[1])&(P[:,1]>r[2])&(P[:,1]<r[3])&(P[:,2]>r[4])&(P[:,2]<r[5])
    P=P[m];N=N[m]; iL,iW=ax[c['L']],ax[c['W']]
    # floor & apex
    yy=P[(np.abs(N[:,1])>0.95)&(P[:,1]<r[2]+1.0),1]; hh,ee=np.histogram(yy,bins=np.arange(r[2],r[2]+1.0,0.02)); fl=ee[np.argmax(hh)]+0.01
    mid=(P[:,iL]>c['mid'][0])&(P[:,iL]<c['mid'][1])
    apex=np.percentile(P[mid,1],99.9)
    print(f"\n=== {name}: floor y={fl:.2f}, apex height H={apex-fl:.2f} m")
    # cross-section profile in the middle part
    print("  height above floor | W-min   W-max   width | (cross-section, middle part of the room)")
    prof=[]
    for h in np.arange(0.2,apex-fl,0.2):
        s=mid&(np.abs(P[:,1]-fl-h)<0.04)
        if s.sum()<50: continue
        lo,hi=np.percentile(P[s,iW],[1,99]); prof.append((h,lo,hi))
        print(f"   {h:4.1f}              {lo:+.3f}  {hi:+.3f}  {hi-lo:.3f}")
    prof=np.array(prof)
    # springing = where width starts to shrink fast
    w=prof[:,2]-prof[:,1]; 
    # wall tilt: fit line through lo(h) and hi(h) for h in 0.3..1.7
    k=(prof[:,0]>=0.3)&(prof[:,0]<=1.7)
    for lab,col,sgn in [('W-min wall',1,1),('W-max wall',2,-1)]:
        p=np.polyfit(prof[k,0],prof[k,col],1); res=prof[k,col]-np.polyval(p,prof[k,0])
        print(f"  {lab}: lean {np.degrees(np.arctan(p[0]))*sgn:+.2f} deg (plus = leans inward), residual rms {res.std()*1000:.1f} mm")
    # length at heights
    cw=(prof[2,1]+prof[2,2])/2
    for h in [0.3,1.0,1.7]:
        for off in [-0.8,0.8]:
            s=(np.abs(P[:,1]-fl-h)<0.04)&(np.abs(P[:,iW]-cw-off)<0.15)
            lo,hi=np.percentile(P[s,iL],[0.5,99.5]); print(f"  length at h={h}, {off:+.1f} m from centre line: {hi-lo:.3f} m  ({lo:+.2f}..{hi:+.2f})")
