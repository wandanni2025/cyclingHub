import { useState, useEffect, useCallback } from 'react';

const FTP_KEY = 'cycling-workout-hub-ftp';
const DEFAULT_FTP = 200;

export function useFTP() {
  const [ftp, setFtpState] = useState<number>(() => {
    const stored = localStorage.getItem(FTP_KEY);
    return stored ? parseInt(stored, 10) : DEFAULT_FTP;
  });

  useEffect(() => {
    localStorage.setItem(FTP_KEY, String(ftp));
  }, [ftp]);

  const setFtp = useCallback((value: number) => {
    const clamped = Math.max(50, Math.min(600, value));
    setFtpState(clamped);
  }, []);

  return { ftp, setFtp };
}
