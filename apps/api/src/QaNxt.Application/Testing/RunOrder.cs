namespace QaNxt.Application.Testing;

/// <summary>REG-008: a run can take its tests in a shuffled order, from a seed, to show whether
/// any test depends on another having run first. The same seed gives the same order on every
/// machine and every .NET version, which System.Random does not promise; the order a failure
/// came from can therefore be run again.</summary>
public static class RunOrder
{
    public static List<T> Shuffle<T>(IReadOnlyList<T> items, int seed)
    {
        var order = items.ToList();
        var state = unchecked((uint)seed);
        double Next()
        {
            // mulberry32, the same generator the worker's seeded walk uses.
            unchecked
            {
                state += 0x6D2B79F5;
                var t = state;
                t = (t ^ (t >> 15)) * (t | 1);
                t ^= t + ((t ^ (t >> 7)) * (t | 61));
                return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0;
            }
        }
        for (var i = order.Count - 1; i > 0; i--)
        {
            var j = (int)(Next() * (i + 1));
            (order[i], order[j]) = (order[j], order[i]);
        }
        return order;
    }

    public static string Label(int seed) => $"order shuffled with seed {seed}";
}
