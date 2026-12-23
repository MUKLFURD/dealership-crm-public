import { api } from '../api';

export interface Said { id: string; who: 'caller' | 'agent'; text: string }
export interface TryTalk { stop(): void }

/** Talks to an AI agent with this computer's microphone. The browser speaks with OpenAI directly, with a key that works once. */
export async function tryTalk(agentId: string, projectId: string, on: { said(list: Said[]): void; state(text: string): void; over(why: string): void }): Promise<TryTalk> {
  const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    .catch(() => { throw new Error('The browser may not use your microphone. Allow it next to the address, then try again.'); });
  const peer = new RTCPeerConnection(), speaker = new Audio();
  let items: Said[] = [], over = false, leaving = '', busy = false;
  const stop = (why = '') => {
    if (over) return;
    over = true;
    mic.getTracks().forEach((t) => t.stop());
    peer.close(); speaker.srcObject = null;
    on.over(why);
  };
  try {
    const { secret, opening } = await api<{ secret: string; opening: string }>('POST', `/api/phone/agents/${agentId}/try`, { projectId });
    speaker.autoplay = true;
    peer.ontrack = (e) => { speaker.srcObject = e.streams[0]; };
    peer.onconnectionstatechange = () => { if (['failed', 'disconnected'].includes(peer.connectionState)) stop('The connection was lost'); };
    mic.getTracks().forEach((t) => peer.addTrack(t, mic));
    const news = peer.createDataChannel('oai-events');
    const send = (m: object) => { if (news.readyState === 'open') news.send(JSON.stringify(m)); };
    const item = (id: string, who: Said['who'], text = '') => {
      const old = items.find((x) => x.id === id);
      items = old ? items.map((x) => (x === old ? { ...x, text: text || x.text } : x)) : [...items, { id, who, text }];
      on.said(items.filter((x) => x.text));
    };
    news.onopen = () => { on.state('Talk now, as if you were a caller'); send({ type: 'response.create', response: { instructions: opening } }); };
    news.onmessage = async (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'response.output_item.added' && m.item.type === 'message') item(m.item.id, 'agent');
      if (m.type === 'response.output_audio_transcript.done') item(m.item_id, 'agent', m.transcript);
      if (m.type === 'input_audio_buffer.committed') item(m.item_id, 'caller');
      if (m.type === 'conversation.item.input_audio_transcription.completed') item(m.item_id, 'caller', m.transcript);
      if (m.type === 'response.created') busy = true;
      if (m.type === 'output_audio_buffer.stopped' && leaving) stop(leaving);
      if (m.type === 'input_audio_buffer.speech_started') leaving = '';
      if (m.type === 'error') on.state(m.error?.message ?? 'OpenAI reported a problem');
      if (m.type !== 'response.done') return;
      busy = false;
      if (m.response.status === 'failed') { stop(m.response.status_details?.error?.message ?? 'The AI could not answer'); return; }
      let reply = false;
      for (const c of m.response.output.filter((o: { type: string }) => o.type === 'function_call')) {
        if (c.name === 'end_call' || c.name === 'transfer_to_person') {
          const why = leaving = c.name === 'end_call' ? 'It said goodbye and hung up.' : 'It put you through to a person. On a real call your team’s phones ring now.';
          // in case its last words were over already
          setTimeout(() => { if (leaving === why) stop(why); }, 8000);
          continue;
        }
        const r = await api('POST', `/api/phone/agents/${agentId}/try/tool`, { projectId, name: c.name, args: JSON.parse(c.arguments || '{}') }).catch((x) => ({ output: `That did not work: ${(x as Error).message}` }));
        send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: c.call_id, output: r.output } });
        if (c.name !== 'wait_for_caller') reply = true;
      }
      if (reply && !busy && !over) send({ type: 'response.create' });
    };
    await peer.setLocalDescription(await peer.createOffer());
    const r = await fetch('https://api.openai.com/v1/realtime/calls', { method: 'POST', body: peer.localDescription!.sdp, headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/sdp' } });
    if (!r.ok) throw new Error(`OpenAI did not take the call (${r.status})`);
    await peer.setRemoteDescription({ type: 'answer', sdp: await r.text() });
  } catch (e) { over = true; mic.getTracks().forEach((t) => t.stop()); peer.close(); throw e; }
  return { stop: () => stop() };
}
