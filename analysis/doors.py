import sys,os,numpy as np
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from load import *
root=sys.argv[1]   # folder with the unpacked scan models
rng=np.random.default_rng(0)
def sample(V,F,dens=20000):
    a,b,c=V[F[:,0]],V[F[:,1]],V[F[:,2]]
    n=np.cross(b-a,c-a); A=np.linalg.norm(n,axis=1)/2; nn=n/np.maximum(2*A[:,None],1e-12)
    k=rng.poisson(A*dens); idx=np.repeat(np.arange(len(F)),k)
    u=rng.random(len(idx)); v=rng.random(len(idx)); m=u+v>1; u[m]=1-u[m]; v[m]=1-v[m]
    return a[idx]+u[:,None]*(b[idx]-a[idx])+v[:,None]*(c[idx]-a[idx]), nn[idx]
# name, model, axis, slab, lateral axis, jamb positions (lo,hi), room floor y, laser apex height, scan apex height
D=[('Sudama entrance','sudama',2,(-3.3,-1.95),0,(-4.8,-3.8),0.05,4.14,4.15,'1.89 (AGP)'),
   ('Karan Chopar','karan-chopar',2,(-2.1,-1.15),0,(0.4,1.25),0.25,3.343,3.37,'not given'),
   ('Gopika','gopika',0,(-1.35,-0.5),2,(0.75,1.6),0.71,3.19,3.20,'1.83 (AGP)'),
   ('Vapiyaka (A)','vapiyaka-vadathika',0,(-0.2,0.5),2,(3.65,4.5),0.07,2.242,2.26,'1.83 (AGP)'),
   ('Vadathika (B)','vapiyaka-vadathika',2,(-2.9,-2.1),0,(3.3,4.1),1.51,2.36,2.32,'not given')]
for name,model,ax,(a0,a1),lat,(j0,j1),fl,Hl,Hs,ref in D:
    V,F=load(root,model); V=np.load(os.path.join(root,model,'V_rot.npy'))
    P,N=sample(V,F)
    m=(P[:,ax]>a0)&(P[:,ax]<a1)&(P[:,lat]>j0-0.35)&(P[:,lat]<j1+0.35)
    P,N=P[m],N[m]
    inside=(P[:,lat]>j0+0.15)&(P[:,lat]<j1-0.15)
    c=P[inside&(N[:,1]<-0.9),1]; f=P[inside&(N[:,1]>0.9)&(P[:,1]<fl+0.6),1]
    yc,yf=np.median(c),np.median(f)
    # along-passage variation
    seg=np.linspace(a0,a1,4); hs=[]
    for s0,s1 in zip(seg[:-1],seg[1:]):
        k=(P[:,ax]>s0)&(P[:,ax]<s1)
        cc=P[k&inside&(N[:,1]<-0.9),1]; ff=P[k&inside&(N[:,1]>0.9)&(P[:,1]<fl+0.6),1]
        hs.append(np.median(cc)-np.median(ff) if len(cc)>50 and len(ff)>50 else np.nan)
    out=[]
    for jj,sgn in ((j0,1),(j1,-1)):
        k=(np.abs(P[:,lat]-jj)<0.2)&(np.abs(N[:,lat])>0.85)&(P[:,1]>yf+0.2)&(P[:,1]<yc-0.2)
        p=np.polyfit(P[k,1],P[k,lat],1); out.append(p)
    wb=np.polyval(out[1],yf)-np.polyval(out[0],yf); wt=np.polyval(out[1],yc)-np.polyval(out[0],yc)
    lean=[90-np.degrees(np.arctan(abs(p[0]))) for p in out]
    sc=Hl/Hs
    print(f"{name:16s} height {yc-yf:.3f} m (scaled {sc*(yc-yf):.3f}; along passage {np.round(hs,3)}), ceiling spread {c.std()*1000:.0f} mm, floor spread {f.std()*1000:.0f} mm")
    print(f"{'':16s} sill above room floor {yf-fl:+.3f} m; width bottom {wb:.3f}, top {wt:.3f}; jamb angles {lean[0]:.1f} / {lean[1]:.1f} deg; laser value: {ref}")
