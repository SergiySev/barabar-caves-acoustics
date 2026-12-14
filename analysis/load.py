import numpy as np, os
def load(root,name):
    c=os.path.join(root,name,'mesh.npz')
    if os.path.exists(c):
        d=np.load(c); return d['V'],d['F']
    vs=[];fs=[]
    with open(os.path.join(root,name,'Scaniverse','Scaniverse.obj')) as f:
        for line in f:
            if line.startswith('v '):
                a=line.split(); vs.append((float(a[1]),float(a[2]),float(a[3])))
            elif line.startswith('f '):
                a=line.split()[1:4]; fs.append([int(t.split('/')[0])-1 for t in a])
    V=np.array(vs);F=np.array(fs)
    np.savez(c,V=V,F=F); return V,F
def tri(V,F):
    a,b,c=V[F[:,0]],V[F[:,1]],V[F[:,2]]
    n=np.cross(b-a,c-a); A=np.linalg.norm(n,axis=1)/2
    n=n/np.maximum(np.linalg.norm(n,axis=1,keepdims=True),1e-12)
    return (a+b+c)/3,n,A
def orient(V,F):
    """rotate about Y so that dominant vertical-wall normals align with X/Z"""
    C,n,A=tri(V,F)
    m=np.abs(n[:,1])<0.15
    ang=np.arctan2(n[m,2],n[m,0])
    # 4-fold symmetric circular mean
    z=np.sum(A[m]*np.exp(4j*ang)); th=np.angle(z)/4
    c,s=np.cos(-th),np.sin(-th)
    R=np.array([[c,0,-s],[0,1,0],[s,0,c]])
    return R,th
