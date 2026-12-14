# rotated coords. L axis = long axis of chamber. roi = [xmin,xmax,ymin,ymax,zmin,zmax]
CH={
 'Sudama (main room)':  dict(model='sudama', roi=[-6.8,3.6,-0.2,4.5,-1.9,4.7], L='x', W='z', mid=[-3.0,2.3]),
 'Karan Chopar':        dict(model='karan-chopar', roi=[-5.3,5.3,0.0,3.9,-0.95,3.75], L='x', W='z', mid=[-4.5,-0.2]),
 'Gopika':              dict(model='gopika', roi=[-0.3,5.95,0.5,4.1,-6.9,7.15], L='z', W='x', mid=[-4.0,0.4]),
 'Vapiyaka (A, flat end, porch)': dict(model='vapiyaka-vadathika', roi=[0.7,6.25,-0.1,2.6,2.3,6.05], L='x', W='z', mid=[2.0,5.5]),
 'Vadathika (B, round end)':      dict(model='vapiyaka-vadathika', roi=[1.5,5.7,1.3,4.1,-8.5,-3.2], L='z', W='x', mid=[-6.2,-4.2]),
}
