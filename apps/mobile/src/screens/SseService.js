import EventSource from 'react-native-sse';
import { useTunerStore } from './useTunerStore';

let es = null;

// Replace 172.20.10.3 with your Spring Boot laptop's IP!
const SPRING_BOOT_URL = 'http://172.20.10.3:8080'; 

export const connectTunerStream = () => {
  if (es) return;

  es = new EventSource(`${SPRING_BOOT_URL}/api/v1/iot/stream`);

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