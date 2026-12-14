# How often do several caves share one resonance by chance, given how many resonances each cave has?
# Data: measured modes below 58.5 Hz from the Chevalier report (balloon tests, 11-12 March 2020).
import numpy as np, json, sys
M={'Vapiyaka':[34.4,55.3,55.5],
   'Vadathika':[38.1],
   'Karan Chopar':[17.2,34.4,44.1,47.0,51.2,56.0],
   'Gopika':[14.7,28.6,34.4,39.2,41.5,47.5,53.6,57.6],
   'Sudama hall':[18.1,31.4,34.5,35.5,37.7,44.7,45.8,51.6,56.6,58.1],
   'Sudama dome':[36.9,37.6,49.4,58.0]}
rng=np.random.default_rng(0)
def best(modes,width):
    """largest number of different caves with a mode inside one window of given width"""
    ev=sorted((f,i) for i,m in enumerate(modes) for f in m); fs=np.array([e[0] for e in ev]); ids=[e[1] for e in ev]
    b=1; j=0
    for i in range(len(ev)):
        while fs[i]-fs[j]>width: j+=1
        b=max(b,len(set(ids[j:i+1])))
    return b
obs={w:best(list(M.values()),w+1e-9) for w in (0.1,0.2)}
print('observed: caves sharing one note within 0.1 Hz:',obs[0.1],' within 0.2 Hz:',obs[0.2])
N=200000
for spread in (0.05,0.10,0.20):
    for names in (list(M),[k for k in M if k!='Sudama dome']):
        cnt={(w,k):0 for w in (0.1,0.2) for k in (3,4)}
        for _ in range(N):
            modes=[np.array(M[k])*np.exp(rng.uniform(-spread,spread)) for k in names]
            for w in (0.1,0.2):
                b=best(modes,w)
                for k in (3,4):
                    if b>=k: cnt[(w,k)]+=1
        print(f"random size change +-{int(spread*100)}%, {len(names)} cavities: "+', '.join(f"P(>= {k} share within {w} Hz)={cnt[(w,k)]/N*100:.2f}%" for w in (0.1,0.2) for k in (3,4)))
