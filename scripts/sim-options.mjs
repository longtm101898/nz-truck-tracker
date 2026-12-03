import { DEFAULTS } from '../public/sim.js';

export function readSimOptions(env = process.env) {
  const read = (name, fallback, allowZero = false) => {
    const value = env[name];
    if (value === undefined) return fallback;
    const number = Number(value);
    if (!value.trim() || !Number.isFinite(number) || (allowZero ? number < 0 : number <= 0)) {
      throw new Error(`${name} must be a finite ${allowZero ? 'non-negative' : 'positive'} number`);
    }
    return number;
  };
  const options = {
    simSpeed: read('SIM_SPEED', DEFAULTS.simSpeed),
    pingMinS: read('PING_MIN_S', DEFAULTS.pingMinS),
    pingMaxS: read('PING_MAX_S', DEFAULTS.pingMaxS),
    gpsNoiseM: read('GPS_NOISE_M', DEFAULTS.gpsNoiseM, true),
  };
  if (options.pingMaxS < options.pingMinS) throw new Error('PING_MAX_S must be at least PING_MIN_S');
  return options;
}
