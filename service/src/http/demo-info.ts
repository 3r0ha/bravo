import type { AppConfig } from '../config.ts';
import type { DemoClock } from '../demo-clock.ts';
import { humanMoment, type DemoInfo } from './layout.ts';

/** Что показать в плашке демонстрации: null — не демо-стенд; scenario — «представим, что сейчас …». */
export async function demoInfo(config: AppConfig, clock: DemoClock): Promise<DemoInfo | null> {
  if (!config.demoMode) return null;
  const state = await clock.state();
  return { scenario: state.shifted ? humanMoment(state.now, config.rules.timezone) : null };
}
