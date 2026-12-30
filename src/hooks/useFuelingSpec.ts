import { useCallback, useEffect, useState } from 'react';
import {
  FUELING_SPEC_EVENT,
  FUELING_SPEC_STORAGE_KEY,
  readFuelingSpec,
  writeFuelingSpec,
  type FuelingGelSpec,
} from '../utils/onBikeFueling';

/**
 * Shared reactive carb-delivery spec preference persisted in localStorage
 * and synced across all open workout cards / modals and browser tabs.
 */
export function useFuelingSpec(): [FuelingGelSpec, (next: FuelingGelSpec) => void] {
  const [spec, setSpecState] = useState<FuelingGelSpec>(() => readFuelingSpec());

  useEffect(() => {
    const handleCustom = (ev: Event) => {
      const detail = (ev as CustomEvent<FuelingGelSpec>).detail;
      if (detail === '25g' || detail === '30g' || detail === 'drink_mix') {
        setSpecState(detail);
      } else {
        setSpecState(readFuelingSpec());
      }
    };
    const handleStorage = (ev: StorageEvent) => {
      if (ev.key === FUELING_SPEC_STORAGE_KEY) {
        setSpecState(readFuelingSpec());
      }
    };
    window.addEventListener(FUELING_SPEC_EVENT, handleCustom);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(FUELING_SPEC_EVENT, handleCustom);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const setSpec = useCallback((next: FuelingGelSpec) => {
    setSpecState(next);
    writeFuelingSpec(next);
  }, []);

  return [spec, setSpec];
}
