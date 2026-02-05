import React, { useEffect, useRef, useState, useCallback } from 'react';
import { 
  GoogleGenAI, 
  LiveServerMessage, 
  Modality, 
  FunctionDeclaration, 
  Type
} from '@google/genai';
import { ConnectionState, LogMessage } from '../types';
import { createPcmBlob, decodeAudioData, base64ToUint8Array } from '../utils/audioUtils';
import { AudioVisualizer } from './AudioVisualizer';
import { Camera, Zap, Radio, Terminal, Square } from 'lucide-react';

const GEMINI_MODEL = 'gemini-2.5-flash-native-audio-preview-12-2025';

interface LiveManagerProps {
  apiKey: string;
  onStateChange: (state: ConnectionState) => void;
}

export const LiveManager: React.FC<LiveManagerProps> = ({ apiKey, onStateChange }) => {
  const [status, setStatus] = useState<ConnectionState>(ConnectionState.DISCONNECTED);
  const [logs, setLogs] = useState<LogMessage[]>([]);
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [capturedImage, setCapturedImage] = useState<string | null>(null);

  // Audio References
  const inputContextRef = useRef<AudioContext | null>(null);
  const outputContextRef = useRef<AudioContext | null>(null);
  const inputSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  
  // Video References
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  
  // Logic References
  const sessionRef = useRef<any>(null);
  const nextStartTimeRef = useRef<number>(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const logContainerRef = useRef<HTMLDivElement>(null);

  // Auto-scroll logs
  useEffect(() => {
    if (logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logs]);

  const addLog = (text: string, sender: LogMessage['sender'], type: LogMessage['type'] = 'text') => {
    setLogs(prev => [...prev, {
      id: Math.random().toString(36).substring(7),
      timestamp: new Date(),
      sender,
      text,
      type
    }]);
  };

  // Tool Definition
  const captureCameraTool: FunctionDeclaration = {
    name: 'capture_visual_context',
    description: 'Captures an image from the user\'s camera to see what they are looking at or holding. Use this when the user asks "what is this?", "what do you see?", or similar visual questions.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  };

  const captureFrame = useCallback((): string | null => {
    if (!videoRef.current || !canvasRef.current) return null;
    
    const video = videoRef.current;
    const canvas = canvasRef.current;
    
    if (video.videoWidth === 0 || video.videoHeight === 0) return null;

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    
    // Draw current frame
    ctx.drawImage(video, 0, 0);
    
    // Get base64 (remove data prefix for API)
    const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
    const base64 = dataUrl.split(',')[1];
    
    setCapturedImage(dataUrl); // For UI preview
    setTimeout(() => setCapturedImage(null), 3000); // Fade out preview
    
    return base64;
  }, []);

  const cleanupAudio = () => {
    // Stop all playing sources
    sourcesRef.current.forEach(source => {
      try { source.stop(); } catch (e) {}
    });
    sourcesRef.current.clear();

    // Close contexts
    if (inputContextRef.current?.state !== 'closed') inputContextRef.current?.close();
    if (outputContextRef.current?.state !== 'closed') outputContextRef.current?.close();

    // Stop tracks
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
    }
    
    // Reset refs
    inputContextRef.current = null;
    outputContextRef.current = null;
    sessionRef.current = null;
    nextStartTimeRef.current = 0;
  };

  const connectToLive = async () => {
    cleanupAudio();
    setStatus(ConnectionState.CONNECTING);
    onStateChange(ConnectionState.CONNECTING);
    setLogs([]);

    try {
      // 1. Initialize Audio Contexts
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      inputContextRef.current = new AudioContextClass({ sampleRate: 16000 });
      outputContextRef.current = new AudioContextClass({ sampleRate: 24000 });

      // Output Analyser for Visualizer
      const analyser = outputContextRef.current.createAnalyser();
      analyser.fftSize = 256;
      analyser.connect(outputContextRef.current.destination);
      outputAnalyserRef.current = analyser;

      // 2. Get Media Stream (Audio + Video)
      // We need video available for the tool to capture, even if we don't stream it constantly.
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          facingMode: "environment" // Prefer back camera on mobile
        }
      });
      streamRef.current = stream;

      // Attach video stream to hidden video element for capture
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play();
        setIsCameraActive(true);
      }

      // 3. Initialize GenAI Client
      const ai = new GoogleGenAI({ apiKey });
      
      const config = {
        model: GEMINI_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: 'You are a helpful, cheerful AI assistant. You can see the user\'s camera only when you call the capture_visual_context tool. If the user asks about what they are showing, call the tool.',
          tools: [{ functionDeclarations: [captureCameraTool] }],
        }
      };

      // 4. Connect
      // We wrap the connect call in a promise to handle the session flow
      const sessionPromise = ai.live.connect({
        ...config,
        callbacks: {
          onopen: () => {
            console.log("Session Opened");
            setStatus(ConnectionState.CONNECTED);
            onStateChange(ConnectionState.CONNECTED);
            addLog("Connected to Gemini Live", 'system', 'info');

            // Setup Audio Input Streaming
            if (!inputContextRef.current || !streamRef.current) return;
            
            const source = inputContextRef.current.createMediaStreamSource(streamRef.current);
            inputSourceRef.current = source;
            
            // Script Processor for raw PCM access
            const processor = inputContextRef.current.createScriptProcessor(4096, 1, 1);
            processorRef.current = processor;

            processor.onaudioprocess = (e) => {
              const inputData = e.inputBuffer.getChannelData(0);
              // Convert to PCM Blob
              const pcmBlob = createPcmBlob(inputData);
              
              // Send to model
              sessionPromise.then(session => {
                session.sendRealtimeInput({ media: pcmBlob });
              });
            };

            source.connect(processor);
            processor.connect(inputContextRef.current.destination);
          },
          onmessage: async (msg: LiveServerMessage) => {
            // Handle Tool Calls (The core requirement)
            if (msg.toolCall) {
              addLog("Model requested visual context...", 'model', 'tool_call');
              
              const responses = [];
              
              for (const fc of msg.toolCall.functionCalls) {
                if (fc.name === 'capture_visual_context') {
                  const base64Image = captureFrame();
                  let result = "Failed to capture image.";
                  
                  if (base64Image) {
                    result = "Image captured and sent.";
                    addLog("Image captured & sent to model", 'system', 'info');
                    
                    // CRITICAL: Send the image data as Realtime Input immediately
                    // This allows the model to "see" before it generates the next audio response.
                    await sessionPromise.then(session => {
                      session.sendRealtimeInput({
                        media: {
                          mimeType: 'image/jpeg',
                          data: base64Image
                        }
                      });
                    });
                  }

                  responses.push({
                    id: fc.id,
                    name: fc.name,
                    response: { result }
                  });
                }
              }

              // Send Tool Response back
              sessionPromise.then(session => {
                session.sendToolResponse({
                  functionResponses: responses
                });
              });
            }

            // Handle Audio Output
            const audioData = msg.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (audioData && outputContextRef.current) {
              try {
                // Determine start time
                let startTime = nextStartTimeRef.current;
                if (startTime < outputContextRef.current.currentTime) {
                  startTime = outputContextRef.current.currentTime;
                }

                // Decode
                const decodedBuffer = await decodeAudioData(
                  base64ToUint8Array(audioData),
                  outputContextRef.current,
                  24000
                );

                // Queue playback
                const source = outputContextRef.current.createBufferSource();
                source.buffer = decodedBuffer;
                
                // Connect to visualiser node -> destination
                if (outputAnalyserRef.current) {
                  source.connect(outputAnalyserRef.current);
                } else {
                  source.connect(outputContextRef.current.destination);
                }

                source.start(startTime);
                nextStartTimeRef.current = startTime + decodedBuffer.duration;
                
                sourcesRef.current.add(source);
                source.onended = () => sourcesRef.current.delete(source);

              } catch (err) {
                console.error("Audio decoding error:", err);
              }
            }

            // Handle Interruptions
            if (msg.serverContent?.interrupted) {
               addLog("Interrupted", 'system', 'info');
               sourcesRef.current.forEach(s => s.stop());
               sourcesRef.current.clear();
               nextStartTimeRef.current = 0;
            }
          },
          onclose: () => {
            setStatus(ConnectionState.DISCONNECTED);
            onStateChange(ConnectionState.DISCONNECTED);
            addLog("Connection closed", 'system', 'info');
          },
          onerror: (err) => {
            console.error("Live API Error:", err);
            addLog(`Error: ${JSON.stringify(err)}`, 'system', 'info');
            setStatus(ConnectionState.ERROR);
            onStateChange(ConnectionState.ERROR);
          }
        }
      });

      sessionRef.current = await sessionPromise;

    } catch (error) {
      console.error("Setup failed", error);
      setStatus(ConnectionState.ERROR);
      onStateChange(ConnectionState.ERROR);
      addLog("Failed to initialize session", 'system', 'info');
    }
  };

  const disconnect = () => {
    if (sessionRef.current) {
      // LiveSession doesn't have an explicit close method in the alpha SDK, 
      // but cleaning up audio/streams triggers the end effectively or relies on callbacks.
      // However, usually we can just rely on dropping the reference and closing streams.
      // Some versions of the SDK might have session.close(), but we'll assume streams closing terminates it.
      // If the SDK supports it: sessionRef.current.close();
    }
    cleanupAudio();
    setStatus(ConnectionState.DISCONNECTED);
    onStateChange(ConnectionState.DISCONNECTED);
    setIsCameraActive(false);
  };

  useEffect(() => {
    return () => {
      disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex flex-col gap-6 w-full max-w-2xl mx-auto">
      
      {/* Visualizers & Status */}
      <div className="relative group">
        <div className="absolute -inset-1 bg-gradient-to-r from-blue-600 to-cyan-600 rounded-2xl blur opacity-25 group-hover:opacity-50 transition duration-1000"></div>
        <div className="relative bg-slate-900 ring-1 ring-slate-800 rounded-2xl p-6">
          
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
               {status === ConnectionState.CONNECTED ? (
                 <span className="flex h-3 w-3 relative">
                   <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
                   <span className="relative inline-flex rounded-full h-3 w-3 bg-green-500"></span>
                 </span>
               ) : (
                 <span className="h-3 w-3 rounded-full bg-slate-600"></span>
               )}
               <span className={`text-sm font-medium ${status === ConnectionState.CONNECTED ? 'text-green-400' : 'text-slate-400'}`}>
                 {status === ConnectionState.CONNECTED ? 'Live Session Active' : status}
               </span>
            </div>
            
            <button
              onClick={status === ConnectionState.CONNECTED ? disconnect : connectToLive}
              disabled={status === ConnectionState.CONNECTING}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-all ${
                status === ConnectionState.CONNECTED 
                  ? 'bg-red-500/10 text-red-400 hover:bg-red-500/20 border border-red-500/50'
                  : 'bg-blue-600 text-white hover:bg-blue-500 shadow-lg shadow-blue-900/50'
              } disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              {status === ConnectionState.CONNECTED ? <Square size={18} fill="currentColor"/> : <Zap size={18}/>}
              {status === ConnectionState.CONNECTED ? 'End Session' : 'Start Live'}
            </button>
          </div>

          {/* Audio Viz */}
          <div className="mb-4">
            <AudioVisualizer 
              analyser={outputAnalyserRef.current} 
              isActive={status === ConnectionState.CONNECTED} 
            />
          </div>

          {/* Hidden Video + Canvas for Capture */}
          <div className="relative overflow-hidden rounded-lg bg-black aspect-video flex items-center justify-center border border-slate-800">
             {!isCameraActive && (
               <div className="text-slate-600 flex flex-col items-center gap-2">
                 <Camera size={32} />
                 <span className="text-sm">Camera inactive</span>
               </div>
             )}
             
             {/* The raw video element (hidden but active) */}
             <video 
               ref={videoRef} 
               autoPlay 
               playsInline 
               muted 
               className={`absolute inset-0 w-full h-full object-cover transform scale-x-[-1] ${!isCameraActive ? 'hidden' : ''}`}
             />
             
             {/* Canvas for snapshots */}
             <canvas ref={canvasRef} className="hidden" />

             {/* Capture Feedback Overlay */}
             {capturedImage && (
               <div className="absolute inset-0 z-20 bg-black/80 flex flex-col items-center justify-center animate-in fade-in duration-300">
                  <div className="p-1 bg-white rounded-lg shadow-2xl transform rotate-3 transition-transform">
                     <img src={capturedImage} alt="Snapshot" className="w-32 h-auto rounded border border-slate-300"/>
                  </div>
                  <span className="mt-2 text-green-400 font-medium text-sm flex items-center gap-1">
                    <Zap size={14}/> Image Sent to Gemini
                  </span>
               </div>
             )}

             <div className="absolute bottom-2 right-2 bg-black/60 backdrop-blur text-xs px-2 py-1 rounded text-slate-300 flex items-center gap-1 pointer-events-none">
                <Radio size={12} className={isCameraActive ? "text-red-500 animate-pulse" : "text-slate-500"} />
                {isCameraActive ? "Camera Live" : "Camera Off"}
             </div>
          </div>
          <p className="text-xs text-slate-500 mt-2 text-center">
            The AI only sees your camera when it explicitly activates the capture tool.
          </p>
        </div>
      </div>

      {/* Logs / Transcript */}
      <div className="bg-slate-900 ring-1 ring-slate-800 rounded-2xl p-6 h-64 flex flex-col">
        <div className="flex items-center gap-2 mb-4 text-slate-400 border-b border-slate-800 pb-2">
           <Terminal size={16} />
           <span className="text-sm font-semibold uppercase tracking-wider">Session Logs</span>
        </div>
        <div ref={logContainerRef} className="flex-1 overflow-y-auto space-y-3 pr-2 scroll-smooth">
          {logs.length === 0 && (
             <div className="text-slate-600 text-sm italic text-center mt-10">
               Ready to connect...
             </div>
          )}
          {logs.map((log) => (
            <div key={log.id} className={`flex flex-col gap-1 text-sm ${
              log.sender === 'user' ? 'items-end' : 'items-start'
            }`}>
               <span className="text-[10px] text-slate-500 uppercase font-bold tracking-widest">
                 {log.sender}
               </span>
               <div className={`px-3 py-2 rounded-lg max-w-[90%] ${
                  log.type === 'tool_call' ? 'bg-purple-900/30 text-purple-200 border border-purple-700/50' :
                  log.type === 'info' ? 'bg-slate-800 text-slate-400 italic' :
                  log.sender === 'user' ? 'bg-blue-600 text-white' : 
                  'bg-slate-700 text-slate-200'
               }`}>
                 {log.text}
               </div>
            </div>
          ))}
        </div>
      </div>

    </div>
  );
};