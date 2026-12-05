'use client';

// #3951 stage 3 — the format an event or booking time is written in: the gym's
// own settings (#1246) read in the device's time zone. The zone is resolved
// after mount, so the server render and the first client render agree; the
// event lists these screens draw only arrive after that.
import { useEffect, useMemo, useState } from 'react';
import type { GymFormatSettings } from '@/lib/gymFormat';
import { deviceTimeZone, eventFormatSettings } from '@/lib/deviceTimeZone';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';

export function useEventFormatSettings(): GymFormatSettings {
  const gym = useGymFormatSettings();
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => { setZone(deviceTimeZone()); }, []);
  return useMemo(() => eventFormatSettings(gym, zone), [gym, zone]);
}
