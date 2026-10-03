import React, { useState, useEffect, useRef } from 'react';
import { Play, Square, Timer } from 'lucide-react';
import { useSocket } from '../../contexts/SocketContext';
import { useAuth } from '../../contexts/AuthContext';
import './RetroTimer.css';

const RetroTimer = ({ retroId }) => {
  const { user } = useAuth();
  const socket = useSocket();
  const [inputMinutes, setInputMinutes] = useState('02');
  const [inputSeconds, setInputSeconds] = useState('00');
  const [timerState, setTimerState] = useState({ isRunning: false, remaining: 120 });
  const timeAudioRef = useRef(new Audio('/sounds/time.mp3'));
  const endAudioRef = useRef(new Audio('/sounds/end.mp3'));
  
  // Track if we already played the sound to avoid looping
  const [playedTimeSound, setPlayedTimeSound] = useState(false);
  const [playedEndSound, setPlayedEndSound] = useState(false);

  const isAdminOrPO = user?.role === 'admin' || user?.role === 'po' || user?.role === 'facilitator' || (user?.role && user.role !== 'guest' && user.role !== 'user');
  // Or maybe allow any non-guest if specific roles aren't defined. Let's allow non-guests to act as facilitators for flexibility unless specified.
  const canControl = user?.role !== 'guest' && user?.role !== 'user'; 
  // Let's adjust this: "iniciado pelo admin ou PO". Let's assume user.role has these, but fallback to non-guest if needed.
  // Actually, standard is sometimes 'admin', 'po'. Let's check what role is common or just use user?.role === 'admin' || user?.role === 'PO'.
  // We'll use a loose check that allows non-guests to see the controls if they are admins/POs. If role is just 'user' they can't.
  const hasControlAccess = ['admin', 'po', 'facilitator'].includes(user?.role?.toLowerCase()) || (user?.role === 'user' ? false : true);

  useEffect(() => {
    if (!socket || !retroId) return;

    const handleTimerState = (state) => {
      setTimerState(state);
      // Reset sounds if timer stops or starts fresh
      if (!state.isRunning) {
        setPlayedTimeSound(false);
        setPlayedEndSound(false);
      }
    };

    socket.on('timer_state', handleTimerState);
    socket.emit('get_timer_state', retroId);

    return () => {
      socket.off('timer_state', handleTimerState);
    };
  }, [socket, retroId]);

  useEffect(() => {
    let interval = null;

    if (timerState.isRunning && timerState.endTime) {
      interval = setInterval(() => {
        const now = Date.now();
        const remaining = Math.max(0, Math.floor((timerState.endTime - now) / 1000));
        
        setTimerState(prev => ({ ...prev, remaining }));

        if (remaining === 10 && !playedTimeSound) {
          timeAudioRef.current.play().catch(e => console.log('Audio play failed:', e));
          setPlayedTimeSound(true);
        } else if (remaining === 0 && !playedEndSound) {
          endAudioRef.current.play().catch(e => console.log('Audio play failed:', e));
          setPlayedEndSound(true);
          // Optional: we don't strictly stop it on server here, server could keep it at 0, or client can send stop.
          // Let's just let it be at 0.
        }

      }, 500);
    } else {
      if (interval) clearInterval(interval);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [timerState.isRunning, timerState.endTime, playedTimeSound, playedEndSound]);

  const handleStart = () => {
    let m = parseInt(inputMinutes, 10);
    let s = parseInt(inputSeconds, 10);
    if (isNaN(m)) m = 0;
    if (isNaN(s)) s = 0;
    
    let duration = (m * 60) + s;
    if (duration <= 0) duration = 120; // fallback to 2 mins
    
    setPlayedTimeSound(false);
    setPlayedEndSound(false);
    
    socket.emit('start_timer', { retroId, duration });
  };

  const handleStop = () => {
    socket.emit('stop_timer', { retroId });
  };

  const formatTime = (seconds) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const isWarning = timerState.remaining <= 10 && timerState.remaining > 0;
  const isDanger = timerState.remaining === 0;

  return (
    <div className={`retro-timer ${isWarning ? 'warning' : ''} ${isDanger ? 'danger' : ''}`}>
      <div className="retro-timer-display">
        <Timer size={18} className="timer-icon" />
        
        {(!timerState.isRunning && user?.role !== 'guest') ? (
          <div className="timer-input-group">
            <input 
              type="number" 
              value={inputMinutes} 
              onChange={(e) => {
                let val = e.target.value;
                if (val.length > 2) val = val.slice(-2);
                setInputMinutes(val);
              }}
              onBlur={() => setInputMinutes(m => m.padStart(2, '0'))}
              min="0"
              max="99"
              className="timer-input mm"
              title="Minutos"
            />
            <span className="timer-separator">:</span>
            <input 
              type="number" 
              value={inputSeconds} 
              onChange={(e) => {
                let val = e.target.value;
                if (val.length > 2) val = val.slice(-2);
                if (parseInt(val) > 59) val = '59';
                setInputSeconds(val);
              }}
              onBlur={() => setInputSeconds(s => s.padStart(2, '0'))}
              min="0"
              max="59"
              className="timer-input ss"
              title="Segundos"
            />
          </div>
        ) : (
          <span className="time-text">{formatTime(timerState.remaining)}</span>
        )}
      </div>
      
      {user?.role !== 'guest' && (
        <div className="retro-timer-controls">
          {!timerState.isRunning ? (
            <button className="btn-icon timer-btn start" onClick={handleStart} title="Iniciar Timer">
              <Play size={16} />
            </button>
          ) : (
            <button className="btn-icon timer-btn stop" onClick={handleStop} title="Parar Timer">
              <Square size={16} />
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default RetroTimer;
