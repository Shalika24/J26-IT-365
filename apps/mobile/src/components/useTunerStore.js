import { create } from 'zustand';

export const useTunerStore = create((set) => ({
  currentSwara: '--',
  detectedHz: 0,
  cents: 0,
  status: 'OFFLINE',
  hardwareStatus: { deviceId: '', noiseFloor: 0, isLive: false },
  pitchHistory: new Array(15).fill(0),
  coachFeed: [],

  setLiveData: (data) => set((state) => {
    const newHistory = [...state.pitchHistory.slice(1), data.cents];
    return {
      currentSwara: data.swara,
      detectedHz: data.detectedHz,
      cents: data.cents,
      status: data.status,
      pitchHistory: newHistory,
      hardwareStatus: { deviceId: data.deviceId, noiseFloor: data.noiseFloor, isLive: true }
    };
  }),

  addCoachFeedback: (tip) => set((state) => ({
    coachFeed: [tip, ...state.coachFeed]
  }))
}));