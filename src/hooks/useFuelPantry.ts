import { useCallback, useEffect, useRef, useState } from 'react';
import type { CoachBrainState, CustomFuelProduct } from '../types';
import { apiClient } from '../services/apiClient';
import {
  FUEL_PANTRY_EVENT,
  FUEL_PANTRY_STORAGE_KEY,
  getDefaultFuelPantry,
  readFuelPantry,
  sanitizeFuelPantry,
  writeFuelPantry,
} from '../utils/fuelPantryStorage';

interface UseFuelPantryOptions {
  authenticated?: boolean;
  serverPantry?: CustomFuelProduct[];
  locale?: 'zh' | 'en';
  onServerSynced?: (items: CustomFuelProduct[]) => void;
  onBrainSynced?: (brain: CoachBrainState) => void;
}

/**
 * Shared reactive Custom Fuel Pantry state across WorkoutModal & NutritionView.
 * - Unauthenticated guests: persisted strictly in localStorage (100% free).
 * - Authenticated users: hydrated from server UserState (`customFuelPantry`) and synced via PUT /api/nutrition/fuel-pantry.
 */
export function useFuelPantry(opts: UseFuelPantryOptions = {}) {
  const { authenticated = false, serverPantry, locale = 'zh', onServerSynced, onBrainSynced } = opts;
  const [pantry, setPantryState] = useState<CustomFuelProduct[]>(() => {
    if (authenticated) {
      return Array.isArray(serverPantry) ? sanitizeFuelPantry(serverPantry) : [];
    }
    return readFuelPantry(locale);
  });
  const [syncing, setSyncing] = useState(false);
  const hydratedServerRef = useRef<string | null>(null);

  // Sync incoming server pantry (only when authenticated & server explicitly returned an array)
  useEffect(() => {
    if (!authenticated) return;
    if (!Array.isArray(serverPantry)) {
      if (hydratedServerRef.current !== '__empty__') {
        hydratedServerRef.current = '__empty__';
        setPantryState([]);
      }
      return;
    }
    const clean = sanitizeFuelPantry(serverPantry);
    const sig = JSON.stringify(clean);
    if (hydratedServerRef.current === sig) return;
    hydratedServerRef.current = sig;
    setPantryState(clean);
    writeFuelPantry(clean);
  }, [authenticated, serverPantry]);

  // Listen to cross-component / cross-tab updates
  useEffect(() => {
    const handleCustom = (ev: Event) => {
      const detail = (ev as CustomEvent<CustomFuelProduct[]>).detail;
      if (Array.isArray(detail)) {
        setPantryState(sanitizeFuelPantry(detail));
      } else {
        setPantryState(readFuelPantry(locale));
      }
    };
    const handleStorage = (ev: StorageEvent) => {
      if (ev.key === FUEL_PANTRY_STORAGE_KEY) {
        setPantryState(readFuelPantry(locale));
      }
    };
    window.addEventListener(FUEL_PANTRY_EVENT, handleCustom);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(FUEL_PANTRY_EVENT, handleCustom);
      window.removeEventListener('storage', handleStorage);
    };
  }, [locale]);

  const commitPantry = useCallback(
    async (nextRaw: CustomFuelProduct[]) => {
      const clean = sanitizeFuelPantry(nextRaw);
      setPantryState(clean);
      writeFuelPantry(clean);
      if (authenticated) {
        hydratedServerRef.current = JSON.stringify(clean);
        setSyncing(true);
        try {
          const res = await apiClient.saveFuelPantry(clean);
          if (Array.isArray(res.customFuelPantry)) {
            onServerSynced?.(res.customFuelPantry);
          }
          if (res.coachBrain) {
            onBrainSynced?.(res.coachBrain);
          }
        } catch {
          // Keep optimistic local copy even if offline/transient error
        } finally {
          setSyncing(false);
        }
      }
      return clean;
    },
    [authenticated, onServerSynced, onBrainSynced]
  );

  const toggleInStock = useCallback(
    (id: string) => {
      const target = pantry.find((p) => p.id === id);
      if (!target) return null;
      const nextInStock = !target.inStock;
      const updated = pantry.map((p) => (p.id === id ? { ...p, inStock: nextInStock } : p));
      void commitPantry(updated);
      return { ...target, inStock: nextInStock };
    },
    [pantry, commitPantry]
  );

  const saveProduct = useCallback(
    (draft: Omit<CustomFuelProduct, 'id'> & { id?: string }) => {
      const id =
        draft.id && draft.id.trim()
          ? draft.id.trim()
          : `fuel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const carbG = Math.max(1, Math.min(150, Math.round(Number(draft.carbG) || 25)));
      const kcal =
        Number.isFinite(draft.kcal) && draft.kcal > 0
          ? Math.round(draft.kcal)
          : Math.round(carbG * 4);
      const item: CustomFuelProduct = {
        id,
        name: draft.name.trim().slice(0, 32),
        kind: draft.kind,
        carbG,
        kcal,
        sodiumMg: Math.max(0, Math.min(2000, Math.round(Number(draft.sodiumMg) || 0))),
        caffeineMg: Math.max(0, Math.min(400, Math.round(Number(draft.caffeineMg) || 0))),
        inStock: draft.inStock,
      };
      const existsIdx = pantry.findIndex((p) => p.id === id);
      const updated =
        existsIdx >= 0
          ? pantry.map((p, i) => (i === existsIdx ? item : p))
          : [...pantry, item];
      void commitPantry(updated);
      return item;
    },
    [pantry, commitPantry]
  );

  const deleteProduct = useCallback(
    (id: string) => {
      const updated = pantry.filter((p) => p.id !== id);
      void commitPantry(updated);
    },
    [pantry, commitPantry]
  );

  const resetDefaults = useCallback(() => {
    void commitPantry(getDefaultFuelPantry(locale));
  }, [locale, commitPantry]);

  const clearPantry = useCallback(() => {
    void commitPantry([]);
  }, [commitPantry]);

  return {
    pantry,
    syncing,
    toggleInStock,
    saveProduct,
    deleteProduct,
    resetDefaults,
    clearPantry,
    commitPantry,
  };
}
