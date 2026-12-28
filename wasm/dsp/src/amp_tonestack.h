// The passive three-knob tone stack of a guitar amplifier (treble, middle, bass), written for
// this project (chat C2). No code was brought in.
//
// The circuit (the common stack found between the preamp and the power amp):
//
//   in --C1--A                       A..O..B   treble pot R1, wiper O is the output
//   in --R4--N --C2-- B              B..M      bass pot R2 as a variable resistor
//             N --C3-- W             M..W..gnd middle pot R3, wiper W
//   O --Rload-- gnd                  the next stage's input resistance
//
// It is solved as a circuit, not from a closed formula: every capacitor becomes a conductance
// with a memory (trapezoidal rule), the six node voltages are solved once per change of a
// knob, and what is left per sample is a three-state filter. Run at the oversampled rate, so
// the trapezoidal rule's frequency warping is far above the audio band.
#pragma once

#include <algorithm>
#include <cmath>

namespace satamp
{

struct StackParts
{
    double R1, R2, R3, R4;     // ohms: treble pot, bass pot, middle pot, the fixed "slope" resistor
    double C1, C2, C3;         // farads
};

class ToneStack
{
public:
    static constexpr int kNodes = 6;   // A, O, B, N, M, W
    static constexpr double kLoad = 1.0e6;

    void reset() noexcept { s[0] = s[1] = s[2] = 0.0; }

    // treble, middle, bass: 0..1 positions of the knobs. Never allocates.
    void design (double sampleRate, const StackParts& p, double treble, double middle, double bass) noexcept
    {
        const auto pos = [] (double x) { return std::max (0.002, std::min (0.998, x)); };
        const double t = pos (treble), m = pos (middle);
        const double l = pos (bass * bass);          // the bass pot has an audio taper
        enum { A, O, B, N, M, W };
        double g[kNodes][kNodes + 4] = {};           // conductances | input | three capacitor memories
        const auto resistor = [&g] (int a, int b, double ohms)
        {
            const double y = 1.0 / ohms;
            if (a >= 0) g[a][a] += y;
            if (b >= 0) g[b][b] += y;
            if (a >= 0 && b >= 0) { g[a][b] -= y; g[b][a] -= y; }
        };
        resistor (A, O, (1.0 - t) * p.R1);
        resistor (O, B, t * p.R1);
        resistor (B, M, l * p.R2);
        resistor (M, W, (1.0 - m) * p.R3);
        resistor (W, -1, m * p.R3);
        resistor (O, -1, kLoad);
        g[N][N] += 1.0 / p.R4;                       // R4 from the input to N
        g[N][kNodes] += 1.0 / p.R4;

        // Capacitor k from node a (or the input when a < 0) to node b. The current from a to b is
        // G (va - vb) - s, where s is the memory.
        const int capA[3] = { -1, N, N }, capB[3] = { A, B, W };
        const double capG[3] = { 2.0 * p.C1 * sampleRate, 2.0 * p.C2 * sampleRate, 2.0 * p.C3 * sampleRate };
        for (int k = 0; k < 3; ++k)
        {
            const int a = capA[k], b = capB[k];
            const double y = capG[k];
            if (a >= 0) { g[a][a] += y; g[a][b] -= y; g[b][a] -= y; g[a][kNodes + 1 + k] += 1.0; }
            else g[b][kNodes] += y;
            g[b][b] += y;
            g[b][kNodes + 1 + k] -= 1.0;
        }

        // Gaussian elimination with pivoting, four right-hand sides at once.
        for (int col = 0; col < kNodes; ++col)
        {
            int best = col;
            for (int r = col + 1; r < kNodes; ++r)
                if (std::abs (g[r][col]) > std::abs (g[best][col])) best = r;
            if (best != col)
                for (int j = 0; j < kNodes + 4; ++j) std::swap (g[col][j], g[best][j]);
            const double inv = 1.0 / g[col][col];
            for (int j = col; j < kNodes + 4; ++j) g[col][j] *= inv;
            for (int r = 0; r < kNodes; ++r)
            {
                if (r == col) continue;
                const double f = g[r][col];
                if (f == 0.0) continue;
                for (int j = col; j < kNodes + 4; ++j) g[r][j] -= f * g[col][j];
            }
        }
        // g[node][kNodes + j] is now the voltage of that node per unit of: the input (j = 0), memory j.
        d = g[O][kNodes];
        for (int j = 0; j < 3; ++j) c[j] = g[O][kNodes + 1 + j];
        for (int k = 0; k < 3; ++k)
        {
            const int a = capA[k], b = capB[k];
            const auto across = [&] (int j) { return (a >= 0 ? g[a][kNodes + j] : (j == 0 ? 1.0 : 0.0)) - g[b][kNodes + j]; };
            bIn[k] = 2.0 * capG[k] * across (0);
            for (int j = 0; j < 3; ++j) a3[k][j] = 2.0 * capG[k] * across (1 + j) - (j == k ? 1.0 : 0.0);
        }
    }

    double run (double x) noexcept
    {
        const double y = d * x + c[0] * s[0] + c[1] * s[1] + c[2] * s[2];
        const double n0 = bIn[0] * x + a3[0][0] * s[0] + a3[0][1] * s[1] + a3[0][2] * s[2];
        const double n1 = bIn[1] * x + a3[1][0] * s[0] + a3[1][1] * s[1] + a3[1][2] * s[2];
        const double n2 = bIn[2] * x + a3[2][0] * s[0] + a3[2][1] * s[1] + a3[2][2] * s[2];
        // The memories are currents of about volts times 2 C fs: tiny values are flushed relative to that.
        s[0] = std::abs (n0) < 1.0e-30 ? 0.0 : n0;
        s[1] = std::abs (n1) < 1.0e-30 ? 0.0 : n1;
        s[2] = std::abs (n2) < 1.0e-30 ? 0.0 : n2;
        return y;
    }

private:
    double a3[3][3] {}, bIn[3] {}, c[3] {}, d = 0.0, s[3] {};
};

} // namespace satamp
