import sys,numpy as np,os,json
sys.path.insert(0,os.path.dirname(__file__))
from load import *
import scipy.sparse as sp, scipy.ndimage as ndi
from scipy.sparse.linalg import lobpcg
rng=np.random.default_rng(1)
C_SOUND=346.5  # m/s at 25 C
def sample(V,F,dens):
    a,b,c=V[F[:,0]],V[F[:,1]],V[F[:,2]]
    A=np.linalg.norm(np.cross(b-a,c-a),axis=1)/2
    k=rng.poisson(A*dens)+1; idx=np.repeat(np.arange(len(F)),k)
    u=rng.random(len(idx)); v=rng.random(len(idx)); m=u+v>1; u[m]=1-u[m]; v[m]=1-v[m]
    return a[idx]+u[:,None]*(b[idx]-a[idx])+v[:,None]*(c[idx]-a[idx])
def solve(mask,h,dirich=None,k=14):
    """mask: fluid voxels. dirich: bool array same shape = cells that touch an open (p=0) face"""
    idx=-np.ones(mask.shape,dtype=np.int64); n=int(mask.sum()); idx[mask]=np.arange(n)
    rows=[];cols=[];diag=np.zeros(n)
    for ax in range(3):
        sl1=[slice(None)]*3; sl2=[slice(None)]*3; sl1[ax]=slice(0,-1); sl2[ax]=slice(1,None)
        a=idx[tuple(sl1)]; b=idx[tuple(sl2)]; m=(a>=0)&(b>=0); a=a[m]; b=b[m]
        rows+= [a,b]; cols+=[b,a]; np.add.at(diag,a,1); np.add.at(diag,b,1)
    if dirich is not None: diag[idx[dirich&mask]]+=2
    rows=np.concatenate(rows); cols=np.concatenate(cols)
    A=sp.coo_matrix((-np.ones(len(rows)),(rows,cols)),shape=(n,n)).tocsr()+sp.diags(diag)
    A=A/h**2 + sp.identity(n)*1e-4
    import pyamg
    ml=pyamg.smoothed_aggregation_solver(A.tocsr()); M=ml.aspreconditioner()
    X=rng.standard_normal((n,k)); 
    w,v=lobpcg(A,X,M=M,largest=False,tol=1e-6,maxiter=300)
    w=np.sort(w)-1e-4; w[w<0]=0
    return C_SOUND*np.sqrt(w)/(2*np.pi), n*h**3
def prune_crevices(mask):
    """Remove dead-end wall crevices and dangling 1-voxel slots via 6-connected opening."""
    struct6 = ndi.generate_binary_structure(3, 1)
    opened = ndi.binary_opening(mask, structure=struct6)
    lab, n = ndi.label(opened, structure=struct6)
    if n == 0:
        return mask
    sizes = np.bincount(lab.ravel())
    sizes[0] = 0
    return lab == int(np.argmax(sizes))


def chamber(Vr,F,roi,seed,h,blockers=(),open_face=None):
    r=np.array(roi,float); lo=r[[0,2,4]]; hi=r[[1,3,5]]
    shape=np.ceil((hi-lo)/h).astype(int)
    P=sample(Vr,F,dens=40/h**2)
    m=np.all((P>lo)&(P<hi),axis=1); ijk=((P[m]-lo)/h).astype(int); ijk=np.minimum(ijk,shape-1)
    wall=np.zeros(shape,bool); wall[ijk[:,0],ijk[:,1],ijk[:,2]]=True
    for b in blockers:
        b=np.array(b,float); i0=np.maximum(((b[[0,2,4]]-lo)/h).astype(int),0); i1=np.minimum(np.ceil((b[[1,3,5]]-lo)/h).astype(int),shape)
        wall[i0[0]:i1[0],i0[1]:i1[1],i0[2]:i1[2]]=True
    # plug scan holes: keep only voxels that 'see' a wall along at least 5 of the 6 axis directions
    cnt=np.zeros(shape,np.int8)
    for ax in range(3):
        cnt+=np.logical_or.accumulate(wall,axis=ax)
        cnt+=np.flip(np.logical_or.accumulate(np.flip(wall,ax),axis=ax),ax)
    lab,_=ndi.label((~wall)&(cnt>=5))   # 6-connectivity
    s=((np.array(seed)-lo)/h).astype(int); L=lab[tuple(s)]; assert L>0,'seed in wall'
    fluid=prune_crevices(lab==L)
    dirich=None
    if open_face:
        ax,side=open_face; dirich=np.zeros(shape,bool); sl=[slice(None)]*3; sl[ax]=0 if side=='min' else -1; dirich[tuple(sl)]=True
    # how much of the fluid touches the ROI faces (leak check)
    touch=0
    for ax in range(3):
        for s_ in (0,-1):
            sl=[slice(None)]*3; sl[ax]=s_; touch+=fluid[tuple(sl)].sum()
    loose=prune_crevices(fluid|(ndi.binary_dilation(fluid)&wall))
    return fluid,loose,dirich,touch*h*h
if __name__=='__main__':
    # self-test on a 10 x 4 x 6 box
    h=0.1; m=np.ones((100,40,60),bool); f,vol=solve(m,h)
    ex=sorted(C_SOUND/2*np.sqrt((a/10)**2+(b/4)**2+(c/6)**2) for a in range(5) for b in range(3) for c in range(4))[:8]
    print('box test FD   :',np.round(f[:8],2)); print('box test exact:',np.round(ex,2))
