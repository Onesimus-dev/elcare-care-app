import { renderHook, act } from '@testing-library/react';
import { useFilterUrlSync } from '../useFilterUrlSync';

// ---------------------------------------------------------------------------
// URL Contract (documented for reference)
// ---------------------------------------------------------------------------
// Supported query keys:
//   q          - search text (string, trimmed; empty string removed)
//   status     - one of: 'active' | 'inactive' | 'pending' (invalid -> default)
//   sort       - one of: 'newest' | 'oldest' | 'price_asc' | 'price_desc' (invalid -> default)
//   page       - positive integer >= 1 (non-numeric / <= 0 / NaN -> 1)
//   minPrice   - non-negative number (negative / NaN -> removed)
//   maxPrice   - non-negative number (negative / NaN -> removed)
//   collection - repeated param, deduplicated, order preserved
//
// Defaults:
//   q: ''  status: 'active'  sort: 'newest'  page: 1  minPrice: undefined
//   maxPrice: undefined  collection: []
//
// Unknown parameters are ignored (never crash) and preserved in the URL.
// Normalization: invalid values fall back to defaults and are removed from
// the URL; valid values are written back in canonical form.
// History: filter changes use replaceState (no new history entry); explicit
// navigation (e.g. reset) uses pushState.
// ---------------------------------------------------------------------------

const DEFAULT_FILTERS = {
  q: '',
  status: 'active',
  sort: 'newest',
  page: 1,
  minPrice: undefined,
  maxPrice: undefined,
  collection: [],
};

function setUrl(search: string) {
  window.history.replaceState({}, '', `/explore${search}`);
}

function currentParams(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}

describe('useFilterUrlSync', () => {
  beforeEach(() => {
    setUrl('');
  });

  describe('defaults', () => {
    it('returns default filter state when the URL has no query params', () => {
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters).toEqual(DEFAULT_FILTERS);
    });

    it('does not add default values to the URL on mount', () => {
      renderHook(() => useFilterUrlSync());
      expect(window.location.search).toBe('');
    });
  });

  describe('valid query values', () => {
    it('restores all supported filter values from the URL', () => {
      setUrl(
        '?q=chair&status=inactive&sort=price_asc&page=3&minPrice=10&maxPrice=50&collection=a&collection=b',
      );
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters).toEqual({
        q: 'chair',
        status: 'inactive',
        sort: 'price_asc',
        page: 3,
        minPrice: 10,
        maxPrice: 50,
        collection: ['a', 'b'],
      });
    });

    it('trims search text', () => {
      setUrl('?q=%20%20chair%20%20');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.q).toBe('chair');
    });
  });

  describe('malformed values', () => {
    it('falls back to default status for an invalid status value', () => {
      setUrl('?status=bogus');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.status).toBe('active');
    });

    it('falls back to default sort for an invalid sort value', () => {
      setUrl('?sort=cheapest');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.sort).toBe('newest');
    });

    it('falls back to page 1 for a non-numeric page', () => {
      setUrl('?page=abc');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.page).toBe(1);
    });

    it('falls back to page 1 for a zero or negative page', () => {
      setUrl('?page=0');
      const { result: zero } = renderHook(() => useFilterUrlSync());
      expect(zero.current.filters.page).toBe(1);

      setUrl('?page=-5');
      const { result: negative } = renderHook(() => useFilterUrlSync());
      expect(negative.current.filters.page).toBe(1);
    });

    it('falls back to page 1 for a fractional page', () => {
      setUrl('?page=2.5');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.page).toBe(1);
    });

    it('drops negative minPrice', () => {
      setUrl('?minPrice=-10');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.minPrice).toBeUndefined();
    });

    it('drops NaN minPrice', () => {
      setUrl('?minPrice=NaN');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.minPrice).toBeUndefined();
    });

    it('drops non-numeric maxPrice', () => {
      setUrl('?maxPrice=abc');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.maxPrice).toBeUndefined();
    });

    it('drops negative maxPrice', () => {
      setUrl('?maxPrice=-1');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.maxPrice).toBeUndefined();
    });

    it('does not crash on empty query values', () => {
      setUrl('?q=&status=&sort=&page=&minPrice=&maxPrice=&collection=');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters).toEqual(DEFAULT_FILTERS);
    });
  });

  describe('conflicting values', () => {
    it('deduplicates repeated collection params preserving order', () => {
      setUrl('?collection=a&collection=b&collection=a&collection=c&collection=b');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.collection).toEqual(['a', 'b', 'c']);
    });

    it('uses the first value when a single-valued param is repeated', () => {
      setUrl('?status=inactive&status=pending&sort=oldest&sort=price_desc');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.status).toBe('inactive');
      expect(result.current.filters.sort).toBe('oldest');
    });

    it('keeps minPrice and maxPrice even when minPrice > maxPrice', () => {
      setUrl('?minPrice=100&maxPrice=10');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.minPrice).toBe(100);
      expect(result.current.filters.maxPrice).toBe(10);
    });
  });

  describe('unknown parameters', () => {
    it('ignores unknown parameters without crashing', () => {
      setUrl('?q=chair&unknown=value&foo=bar&status=active');
      const { result } = renderHook(() => useFilterUrlSync());
      expect(result.current.filters.q).toBe('chair');
      expect(result.current.filters.status).toBe('active');
    });

    it('preserves unknown parameters in the URL', () => {
      setUrl('?unknown=value&q=chair');
      renderHook(() => useFilterUrlSync());
      expect(currentParams().get('unknown')).toBe('value');
    });
  });

  describe('normalization', () => {
    it('removes invalid values from the URL after normalization', () => {
      setUrl('?status=bogus&sort=cheapest&page=abc&minPrice=-1');
      renderHook(() => useFilterUrlSync());
      const params = currentParams();
      expect(params.get('status')).toBeNull();
      expect(params.get('sort')).toBeNull();
      expect(params.get('page')).toBeNull();
      expect(params.get('minPrice')).toBeNull();
    });

    it('writes canonical deduplicated collection params back to the URL', () => {
      setUrl('?collection=a&collection=b&collection=a');
      renderHook(() => useFilterUrlSync());
      expect(currentParams().getAll('collection')).toEqual(['a', 'b']);
    });

    it('removes empty search text from the URL', () => {
      setUrl('?q=%20%20');
      renderHook(() => useFilterUrlSync());
      expect(currentParams().get('q')).toBeNull();
    });
  });

  describe('browser history updates', () => {
    it('uses replaceState when filters change (no new history entry)', () => {
      const replaceSpy = jest.spyOn(window.history, 'replaceState');
      const pushSpy = jest.spyOn(window.history, 'pushState');
      const { result } = renderHook(() => useFilterUrlSync());

      act(() => {
        result.current.setFilter('q', 'chair');
      });

      expect(replaceSpy).toHaveBeenCalled();
      expect(pushSpy).not.toHaveBeenCalled();
      expect(currentParams().get('q')).toBe('chair');

      replaceSpy.mockRestore();
      pushSpy.mockRestore();
    });

    it('updates the URL predictably when multiple filters change', () => {
      const { result } = renderHook(() => useFilterUrlSync());

      act(() => {
        result.current.setFilter('status', 'pending');
        result.current.setFilter('page', 2);
      });

      const params = currentParams();
      expect(params.get('status')).toBe('pending');
      expect(params.get('page')).toBe('2');
    });

    it('removes a param from the URL when reset to its default', () => {
      setUrl('?q=chair&page=3');
      const { result } = renderHook(() => useFilterUrlSync());

      act(() => {
        result.current.setFilter('q', '');
        result.current.setFilter('page', 1);
      });

      const params = currentParams();
      expect(params.get('q')).toBeNull();
      expect(params.get('page')).toBeNull();
    });

    it('restores the same filter state after a simulated refresh', () => {
      const { result } = renderHook(() => useFilterUrlSync());

      act(() => {
        result.current.setFilter('q', 'lamp');
        result.current.setFilter('status', 'inactive');
        result.current.setFilter('sort', 'price_desc');
        result.current.setFilter('page', 4);
      });

      const sharedUrl = window.location.search;

      // Simulate a refresh by re-mounting with the same URL.
      const { result: refreshed } = renderHook(() => useFilterUrlSync());
      expect(window.location.search).toBe(sharedUrl);
      expect(refreshed.current.filters).toEqual(result.current.filters);
    });
  });
});