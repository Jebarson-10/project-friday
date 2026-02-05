export enum ConnectionState {
  DISCONNECTED = 'DISCONNECTED',
  CONNECTING = 'CONNECTING',
  CONNECTED = 'CONNECTED',
  ERROR = 'ERROR'
}

export interface AudioContextConfig {
  sampleRate: number;
}

export interface FunctionCallArgs {
  [key: string]: any;
}

export interface LogMessage {
  id: string;
  timestamp: Date;
  sender: 'user' | 'model' | 'system';
  text: string;
  type?: 'text' | 'tool_call' | 'tool_response' | 'info';
}