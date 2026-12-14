"""Compute many acoustic modes of Sudama (hall + passage + dome, door open) on a voxel grid.
usage: sudama_modes.py <models_root> <h> <kmodes> <out.npz>"""
import sys,os,time,warnings,numpy as np
warnings.filterwarnings('ignore')
sys.path.insert(0,os.path.dirname(__file__))
from load import *; import modes
import scipy.sparse as sp
from scipy.sparse.linalg import eigsh
root=sys.argv[1]; h=float(sys.argv[2]); K=int(sys.argv[3]); out=sys.argv[4]
V,F=load(root,'sudama'); Vr=np.load(os.path.join(root,'sudama','V_rot.npy'))
roi=[-6.8,10.4,-0.2,4.5,-3.45,4.7]
fluid,loose,dirich,touch=modes.chamber(Vr,F,roi,(0,1.5,1.5),h,[],(2,'min'))
mask=loose if (len(sys.argv)>5 and sys.argv[5]=='loose') else fluid
raw_cells=int(mask.sum())
mask=modes.prune_crevices(mask)
print('pruned crevice voxels',raw_cells-int(mask.sum()))
print('tight vol',fluid.sum()*h**3,'loose vol',loose.sum()*h**3)
print('cells',mask.sum(),'volume',mask.sum()*h**3,'shape',mask.shape,flush=True)
idx=-np.ones(mask.shape,dtype=np.int64); n=int(mask.sum()); idx[mask]=np.arange(n)
rows=[];cols=[];diag=np.zeros(n)
for ax in range(3):
    s1=[slice(None)]*3; s2=[slice(None)]*3; s1[ax]=slice(0,-1); s2[ax]=slice(1,None)
    a=idx[tuple(s1)]; b=idx[tuple(s2)]; m=(a>=0)&(b>=0); a=a[m]; b=b[m]
    rows+=[a,b]; cols+=[b,a]; np.add.at(diag,a,1); np.add.at(diag,b,1)
diag[idx[dirich&mask]]+=2
rows=np.concatenate(rows); cols=np.concatenate(cols)
A=(sp.coo_matrix((-np.ones(len(rows)),(rows,cols)),shape=(n,n)).tocsc()+sp.diags(diag).tocsc())/h**2
t=time.time()
w,v=eigsh(A,k=K,sigma=-0.01,which='LM')
o=np.argsort(w); w=w[o]; v=v[:,o]
f=modes.C_SOUND*np.sqrt(np.maximum(w,0))/(2*np.pi)
print('eigsh time %.0fs'%(time.time()-t),'f range',f[0],f[-1],flush=True)
np.savez(out,f=f,v=v.astype(np.float32),mask=mask,lo=np.array(roi)[[0,2,4]],h=h)
print(np.round(f[:16],2))
