import sys,numpy as np,os
sys.path.insert(0,os.path.dirname(__file__))
from load import *
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
root=sys.argv[1]; out=sys.argv[2]
for name in ['sudama','karan-chopar','gopika','vapiyaka-vadathika','visvazopri','sitamari-cave','son-bhandar-01']:
    if not os.path.isdir(os.path.join(root,name)):
        print(f"\n== {name}: no scan in {root}, skipped"); continue
    V,F=load(root,name); R,th=orient(V,F); V2=V@R.T
    np.save(os.path.join(root,name,'V_rot.npy'),V2)
    C,n,A=tri(V2,F)
    print(f"\n== {name}: rot {np.degrees(th):.2f} deg, total area {A.sum():.0f} m2, median tri edge {np.sqrt(np.median(A)*2.3)*100:.1f} cm")
    fig,ax=plt.subplots(1,3,figsize=(21,7))
    for a,(i,j,t) in zip(ax,[(0,2,'top X-Z'),(0,1,'side X-Y'),(2,1,'side Z-Y')]):
        a.hist2d(V2[:,i],V2[:,j],bins=300,cmap='gray_r',norm=matplotlib.colors.LogNorm())
        a.set_aspect('equal'); a.set_title(f'{name} rotated {t}'); a.grid(alpha=.3)
        a.xaxis.set_major_locator(matplotlib.ticker.MultipleLocator(1)); a.yaxis.set_major_locator(matplotlib.ticker.MultipleLocator(1))
    fig.tight_layout(); fig.savefig(os.path.join(out,name+'_rot.png'),dpi=70); plt.close(fig)
    for ax_i,lab in [(0,'X'),(2,'Z'),(1,'Y')]:
        m=np.abs(n[:,ax_i])>0.97
        h,e=np.histogram(C[m,ax_i],bins=np.arange(C[:,ax_i].min(),C[:,ax_i].max()+0.05,0.05),weights=A[m])
        idx=np.argsort(h)[::-1][:8]
        print(f"  {lab}-normal planes (pos m: area m2):",', '.join(f"{e[i]+0.025:+.2f}:{h[i]:.1f}" for i in sorted(idx)))
