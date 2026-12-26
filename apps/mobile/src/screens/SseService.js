import EventSource from 'react-native-sse';
import { useTunerStore } from './useTunerStore';
import { IOT_STREAM_URL } from '../config/env';

let es = null;
let feedbackCounter = 0;

const handleFeedbackEvent = (event) => {
  if (!event.data) return;
  const feedback = JSON.parse(event.data);
  const ts = feedback.timestamp || Date.now();
  useTunerStore.getState().addCoachFeedback({
    id: `${ts}-${feedbackCounter++}`,
    swara: feedback.swara,
    status: feedback.status,
    instrument: feedback.instrument || 'VOCAL',
    mode: feedback.mode || 'LIVE_FEEDBACK',
    oledTip: feedback.oledTip || '',
    detailedCoaching: feedback.detailedCoaching || feedback.fullFeedback || '',
    nextExercise: feedback.nextExercise || '',
    tip: feedback.detailedCoaching || feedback.fullFeedback || '',
  });
};

export const connectTunerStream = () => {
  if (es) return;

  es = new EventSource(IOT_STREAM_URL);

  es.addEventListener('pitch-live', (event) => {
    if (event.data) {
      const data = JSON.parse(event.data);
      useTunerStore.getState().setLiveData(data);
    }
  });

  es.addEventListener('ai-feedback', handleFeedbackEvent);
  es.addEventListener('pitch-feedback', handleFeedbackEvent);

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
