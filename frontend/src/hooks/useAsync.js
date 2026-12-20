import { useCallback, useEffect, useRef, useState } from 'react';

export function useAsync(loader, dependencies = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  const hasDataRef = useRef(false);
  const requestIdRef = useRef(0);
  const abortControllerRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  const execute = useCallback(async ({ silent = false } = {}) => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;

    const useBackground = silent && hasDataRef.current;
    if (useBackground) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);

    try {
      const result = await loaderRef.current({ signal: controller.signal });
      if (!mountedRef.current || requestId !== requestIdRef.current || controller.signal.aborted) {
        return;
      }
      hasDataRef.current = true;
      setData(result);
    } catch (caught) {
      if (
        caught?.name === 'AbortError' ||
        !mountedRef.current ||
        requestId !== requestIdRef.current ||
        controller.signal.aborted
      ) {
        return;
      }
      setError(caught);
    } finally {
      if (mountedRef.current && requestId === requestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    execute({ silent: hasDataRef.current });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...dependencies, execute]);

  const reload = useCallback(
    (options = {}) => execute({ silent: options.silent ?? hasDataRef.current }),
    [execute],
  );

  return { data, error, loading, refreshing, reload };
}
