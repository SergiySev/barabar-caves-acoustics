"""What limits the reverberation in the Barabar caves: walls, door or air?

Data: third-octave reverberation times, volumes and surfaces from the
Chevalier report (balloon bursts, 11-12 March 2020).

Sabine with all terms:   0.161 * V / T = alpha*S + tau*S_door + 4*m*V
  alpha*S    walls          (the report puts everything into this term)
  tau*S_door open door      (tau = 1 when the door is large against the wavelength)
  4*m*V      air            (ISO 9613-1; depends on temperature and humidity)

Limits: the humidity was not recorded (50 % assumed); the door term is only
valid above about 500 Hz; above 8 kHz the air term alone is larger than the
measured loss, so no wall value can be given there.

Run:  python absorption.py
"""
import numpy as np

F = np.array([50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600,
              2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000], float)
# reverberation time [s]: Vapiyaka, Vadathika, Karan Chopar, Gopika, Sudama hall, Sudama dome
TR = np.array([
    [43, 68, 13, 24, 23, 62], [37, 70, 17, 21, 25, 54], [31, 53, 12, 31, 31, 62], [28, 45, 11, 43, 22, 40],
    [27, 36, 13, 28, 16, 34], [16, 24, 9.6, 19, 14, 28], [16, 20, 9.7, 19, 11, 24], [10, 19, 7.7, 14, 10, 21],
    [7.7, 8.2, 6.2, 13, 10, 16], [5.3, 7.1, 5.5, 11, 8, 12], [5.5, 5.5, 4.8, 10, 7.4, 9.4],
    [4.4, 4.0, 4.3, 9.1, 6.8, 8.2], [3.3, 3.7, 3.6, 7.8, 6.3, 7.0], [3.1, 3.2, 3.5, 7.0, 6.0, 5.9],
    [2.6, 2.8, 3.2, 6.4, 5.4, 5.5], [2.4, 2.7, 3.0, 5.9, 4.8, 4.8], [2.3, 2.5, 2.9, 5.3, 4.6, 4.4],
    [2.2, 2.3, 2.6, 4.6, 4.1, 4.0], [1.8, 2.0, 2.4, 3.9, 3.7, 3.5], [1.6, 1.8, 2.2, 3.3, 3.1, 3.1],
    [1.4, 1.6, 2.0, 2.6, 2.7, 2.7], [1.2, 1.3, 1.7, 2.0, 2.2, 2.2], [1.0, 1.1, 1.4, 1.5, 1.8, 1.8],
    [0.82, 0.84, 1.1, 1.1, 1.3, 1.4], [0.65, 0.65, 0.88, 0.83, 1.0, 1.1], [0.52, 0.50, 0.65, 0.61, 0.76, 0.81],
    [0.42, 0.41, 0.54, 0.52, 0.65, 0.62]])
NAMES = ["Vapiyaka", "Vadathika", "Karan Chopar", "Gopika", "Sudama hall", "Sudama dome"]
V = np.array([34.10, 29.85, 124.65, 187.27, 207.13, 86.18])      # m3
S = np.array([63.37, 55.49, 158.26, 209.90, 227.46, 102.98])     # m2
# open area of the door [m2]: trapezoid, about 0.87 m at the sill, 0.72 m at the top, 1.83 m high
# (door sizes from the Lazime report; inner door of Sudama from the AGP report).
# Sudama hall has two openings (entrance + passage to the dome); the dome has one.
SD = np.array([1.42, 1.52, 1.40, 1.52, 3.31, 1.45])


def air_m(f, t_c=21.5, rh=50.0, pa=101.325):
    """Energy attenuation constant of air m [1/m], ISO 9613-1."""
    T, T0, T01, pr = t_c + 273.15, 293.15, 273.16, 101.325
    psat = pr * 10 ** (-6.8346 * (T01 / T) ** 1.261 + 4.6151)
    h = rh * psat / pa
    fro = pa / pr * (24 + 4.04e4 * h * (0.02 + h) / (0.391 + h))
    frn = pa / pr * (T / T0) ** -0.5 * (9 + 280 * h * np.exp(-4.170 * ((T / T0) ** (-1 / 3) - 1)))
    a = 8.686 * f ** 2 * (1.84e-11 * (pr / pa) * (T / T0) ** 0.5 + (T / T0) ** -2.5 * (
        0.01275 * np.exp(-2239.1 / T) / (fro + f ** 2 / fro) + 0.1068 * np.exp(-3352.0 / T) / (frn + f ** 2 / frn)))
    return a / 4.343                                   # dB/m -> 1/m (energy)


def alpha_min(f):
    """Smallest possible absorption of any rigid smooth wall (viscous + thermal
    boundary layer in air, random incidence): about 1.8e-4 * sqrt(f)."""
    return 1.8e-4 * np.sqrt(f)


if __name__ == "__main__":
    A = 0.161 * V[None, :] / TR                        # total absorption area per band and room [m2]

    print("1) Mean share of the losses (all six rooms), humidity 50 %")
    print("   f [Hz]   total A   air    door   left for walls   alpha walls   lowest possible alpha")
    m = air_m(F)
    for i, f in enumerate(F):
        air = 4 * m[i] * V
        door = SD if f >= 400 else np.full(6, np.nan)   # below 400 Hz the door is small against the wavelength
        wall = A[i] - air - np.nan_to_num(door)
        al = wall / S
        if f >= 400:
            print(f"   {f:6.0f}   {A[i].mean():6.2f}   {100*np.mean(air/A[i]):4.0f}%  {100*np.mean(door/A[i]):4.0f}%   "
                  f"{100*np.mean(wall/A[i]):4.0f}%            {al.mean():+.4f}       {alpha_min(f):.4f}")
        else:
            print(f"   {f:6.0f}   {A[i].mean():6.2f}   {100*np.mean(air/A[i]):4.0f}%    --    (door area {SD.mean():.2f} m2 is "
                  f"{SD.mean()/A[i].mean():.1f}x the total)   alpha if all on walls {np.mean(A[i]/S):.4f} / {alpha_min(f):.4f}")

    print("\n2) What if the walls were NOT polished? Sudama hall, wall alpha raised by a given amount.")
    j = 4
    print("   f [Hz]   T measured   T with alpha +0.005   T with alpha +0.01   T with alpha +0.02")
    for f in (125, 250, 500, 1000, 2000, 4000):
        i = int(np.where(F == f)[0][0])
        row = [0.161 * V[j] / (A[i, j] + d * S[j]) for d in (0.005, 0.01, 0.02)]
        print(f"   {f:6.0f}     {TR[i, j]:5.1f}          {row[0]:5.1f}                {row[1]:5.1f}               {row[2]:5.1f}")

    print("\n3) Speech in the caves (measured T at 500-1000 Hz)")
    for j, n in enumerate(NAMES):
        T = TR[[10, 13], j].mean()
        c50 = 10 * np.log10(np.exp(13.8 * 0.05 / T) - 1)       # early/late energy, diffuse-field estimate
        rc = 0.057 * np.sqrt(V[j] / T)
        print(f"   {n:13s} T = {T:4.1f} s, clarity C50 = {c50:5.1f} dB (good speech needs > 0), "
              f"direct sound wins only within {rc:.2f} m")
