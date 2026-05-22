import { useState, useCallback, useEffect } from 'react';
import { Workout } from '../types';

const STORAGE_KEY = 'cwh_favorites';

function loadFavorites(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveFavorites(favs: Record<string, string>) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(favs));
}

export function useFavorites() {
  const [favorites, setFavorites] = useState<Record<string, string>>(loadFavorites);

  // Sync across tabs
  useEffect(() => {
    const handler = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setFavorites(e.newValue ? JSON.parse(e.newValue) : {});
      }
    };
    window.addEventListener('storage', handler);
    return () => window.removeEventListener('storage', handler);
  }, []);

  const toggleFavorite = useCallback((workoutId: string) => {
    setFavorites(prev => {
      const next = { ...prev };
      if (next[workoutId]) {
        delete next[workoutId];
      } else {
        next[workoutId] = new Date().toISOString();
      }
      saveFavorites(next);
      return next;
    });
  }, []);

  const isFavorite = useCallback((workoutId: string): boolean => {
    return !!favorites[workoutId];
  }, [favorites]);

  const getFavoriteAt = useCallback((workoutId: string): string | null => {
    return favorites[workoutId] || null;
  }, [favorites]);

  const applyFavorites = useCallback((workouts: Workout[]): Workout[] => {
    return workouts.map(w => ({
      ...w,
      favoriteAt: favorites[w.id] || null,
    }));
  }, [favorites]);

  return { favorites, toggleFavorite, isFavorite, getFavoriteAt, applyFavorites };
}
