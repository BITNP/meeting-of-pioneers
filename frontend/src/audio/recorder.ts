import { PCM_PROCESSOR_NAME, pcmProcessorCode } from './pcm-processor'

export interface MicRecorder {
  stop: () => void
}

/**
 * 打开麦克风，用 AudioWorklet 实时降采样为 16kHz 单声道 Int16 PCM，
 * 每个处理块通过 onPcm 回调交给调用方（通常是 WebSocket）。
 */
export async function startMicRecording(
  onPcm: (chunk: Int16Array) => void,
  targetRate = 16000,
): Promise<MicRecorder> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  })

  let ctx: AudioContext | null = null
  try {
    const AudioCtx: typeof AudioContext =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    ctx = new AudioCtx()
    const source = ctx.createMediaStreamSource(stream)

    const blob = new Blob([pcmProcessorCode], { type: 'application/javascript' })
    const url = URL.createObjectURL(blob)
    await ctx.audioWorklet.addModule(url)
    URL.revokeObjectURL(url)

    const node = new AudioWorkletNode(ctx, PCM_PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      processorOptions: { sampleRate: ctx.sampleRate, targetRate },
    })
    node.port.onmessage = (event: MessageEvent<Int16Array>) => {
      if (event.data && event.data.length > 0) onPcm(event.data)
    }

    source.connect(node)
    await ctx.resume()

    let stopped = false
    return {
      stop() {
        if (stopped) return
        stopped = true
        node.port.onmessage = null
        node.disconnect()
        source.disconnect()
        stream.getTracks().forEach((track) => track.stop())
        void ctx?.close()
      },
    }
  } catch (err) {
    // 初始化失败时释放麦克风，避免权限一直被占用
    stream.getTracks().forEach((track) => track.stop())
    void ctx?.close()
    throw err
  }
}
