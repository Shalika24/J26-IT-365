import EventSource from 'react-native-sse';
import { useTunerStore } from './useTunerStore';
import { IOT_STREAM_URL } from '../config/env';

let es = null;

export const connectTunerStream = () => {
  if (es) return;

  es = new EventSource(IOT_STREAM_URL);

  es.addEventListener('pitch-live', (event) => {
    if (event.data) {
      const data = JSON.parse(event.data);
      useTunerStore.getState().setLiveData(data);
    }
  });

  es.addEventListener('pitch-feedback', (event) => {
    if (event.data) {
      const feedback = JSON.parse(event.data);
      useTunerStore.getState().addCoachFeedback({
        id: Date.now().toString(),
        swara: feedback.swara,
        status: feedback.status,
        tip: feedback.fullFeedback
      });
    }
  });

  es.addEventListener('error', (err) => {
    console.warn("SSE Disconnected, retrying...", err);
  });
};

export const disconnectTunerStream = () => {
  if (es) {
    es.close();
    es = null;
  }
};