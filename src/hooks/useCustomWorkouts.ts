import { useState, useCallback, useEffect } from 'react';
import { Workout } from '../types';

const STORAGE_KEY = 'cwh_custom_workouts';

function loadCustomWorkouts(): Workout[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveCustomWorkouts(workouts: Workout[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(workouts));
}

export function useCustomWorkouts() {
  const [customWorkouts, setCustomWorkouts] = useState<Workout[]>(loadCustomWorkouts);

  // Sync across tabs
  useEffect(() => {
    const handler = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setCustomWorkouts(e.newValue ? JSON.parse(e.newValue) : []);
      }
    };
    window.addEventListener('storage', handler);
    return () => window.removeEventListener('storage', handler);
  }, []);

  const addCustomWorkout = useCallback((workout: Workout) => {
    setCustomWorkouts(prev => {
      const next = [workout, ...prev];
      saveCustomWorkouts(next);
      return next;
    });
  }, []);

  const deleteCustomWorkout = useCallback((id: string) => {
    setCustomWorkouts(prev => {
      const next = prev.filter(w => w.id !== id);
      saveCustomWorkouts(next);
      return next;
    });
  }, []);

  const updateCustomWorkout = useCallback((id: string, updates: Partial<Workout>) => {
    setCustomWorkouts(prev => {
      const next = prev.map(w => w.id === id ? { ...w, ...updates } : w);
      saveCustomWorkouts(next);
      return next;
    });
  }, []);

  return { customWorkouts, addCustomWorkout, deleteCustomWorkout, updateCustomWorkout };
}
