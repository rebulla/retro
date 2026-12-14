import React, { useState, useEffect, useRef } from 'react';
import YouTube from 'react-youtube';
import { useSocket } from '../../contexts/SocketContext';
import { useAuth } from '../../contexts/AuthContext';
import { useSettings } from '../../contexts/SettingsContext';
import { auth as firebaseAuth } from '../../config/firebase';
import { Music, Play, Pause, Settings, Check, Volume2, VolumeX, ChevronDown, ChevronUp, GripHorizontal } from 'lucide-react';
import './RetroRadio.css';

const extractYouTubeId = (url) => {
  if (!url) return null;
  
  // Handle Playlist
  const listMatch = url.match(/[?&]list=([^#\&\?]*)/);
  if (listMatch && listMatch[1]) {
    return { type: 'playlist', id: listMatch[1] };
  }
  
  // Handle Video
  const videoMatch = url.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/);
  if (videoMatch && videoMatch[1]) {
    return { type: 'video', id: videoMatch[1] };
  }
  
  return null;
};

const RetroRadio = ({ retroId }) => {
  const socket = useSocket();
  const { canManageActiveSquad } = useAuth();
  const { volume, updateVolume, soundEnabled, updateSoundEnabled } = useSettings();
  
  const [radioState, setRadioState] = useState({
    url: '',
    isPlaying: false,
    timestamp: 0,
    timeAtUpdate: Date.now()
  });
  
  const [localUrl, setLocalUrl] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [playerReady, setPlayerReady] = useState(false);
  const [isPlayingLocally, setIsPlayingLocally] = useState(false);
  
  // Drag state
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef({ startX: 0, startY: 0, startPosX: 0, startPosY: 0 });

  const playerRef = useRef(null);
  const radioStateRef = useRef(radioState);
  
  useEffect(() => {
    radioStateRef.current = radioState;
  }, [radioState]);

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e) => {
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      setPosition({
        x: dragRef.current.startPosX + dx,
        y: dragRef.current.startPosY + dy
      });
    };

    const handleMouseUp = () => {
      setIsDragging(false);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging]);

  const handleMouseDown = (e) => {
    if (e.button !== 0) return; // Only left click
    setIsDragging(true);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startPosX: position.x,
      startPosY: position.y
    };
    e.preventDefault();
  };

  useEffect(() => {
    if (playerReady && playerRef.current) {
      const player = playerRef.current;
      try {
        if (!soundEnabled) {
          player.mute();
        } else {
          player.unMute();
          player.setVolume(volume);
        }
      } catch (e) {
        console.warn('YouTube Player volume sync ignored', e);
      }
    }
  }, [volume, soundEnabled, playerReady]);

  const canManageRadio = canManageActiveSquad;

  useEffect(() => {
    if (!socket || !retroId) return;
    
    const handleRadioState = (newState) => {
      setRadioState(newState);
      
      if (!playerRef.current) return;
      
      const player = playerRef.current;
      if (!player) return;

      try {
        if (newState.isPlaying) {
          // Calculate estimated timestamp
          const elapsed = (Date.now() - newState.timeAtUpdate) / 1000;
          const targetTime = newState.timestamp + elapsed;
          
          player.seekTo(targetTime, true);
          player.playVideo();
        } else {
          player.pauseVideo();
          player.seekTo(newState.timestamp, true);
        }
      } catch (e) {
        console.warn('Error syncing player', e);
      }
    };

    socket.on('radio_state', handleRadioState);
    
    // Explicitly request current state in case we missed the join_retro response
    socket.emit('get_radio_state', retroId);

    return () => {
      socket.off('radio_state', handleRadioState);
    };
  }, [socket, retroId]);

  const handleReady = (event) => {
    playerRef.current = event.target;
    setPlayerReady(true);
    
    try {
      if (!soundEnabled) {
        event.target.mute();
      } else {
        event.target.unMute();
        event.target.setVolume(volume);
      }
    } catch (e) {
      console.warn('YouTube Player initial volume set ignored', e);
    }
    
    // Use the ref to ensure we have the absolute latest state when the player becomes ready
    const currentRadioState = radioStateRef.current;
    
    if (currentRadioState.isPlaying) {
      const elapsed = (Date.now() - currentRadioState.timeAtUpdate) / 1000;
      event.target.seekTo(currentRadioState.timestamp + elapsed, true);
      event.target.playVideo();
    } else {
      event.target.seekTo(currentRadioState.timestamp, true);
    }
  };

  const handleManualSync = () => {
    if (!playerRef.current) return;
    const player = playerRef.current;
    try {
      const elapsed = (Date.now() - radioState.timeAtUpdate) / 1000;
      player.seekTo(radioState.timestamp + elapsed, true);
      player.playVideo();
    } catch (e) {
      console.warn('Manual sync failed', e);
    }
  };

  const handleUpdateRadio = async (isPlaying) => {
    if (!canManageRadio || !playerRef.current) return;
    const player = playerRef.current;
    
    let currentTime = 0;
    try {
      currentTime = await player.getCurrentTime();
    } catch (e) {
      console.warn('Could not get current time');
    }
    
    const newState = {
      url: radioState.url,
      isPlaying,
      timestamp: currentTime,
      timeAtUpdate: Date.now()
    };
    
    setRadioState(newState);
    const token = await firebaseAuth.currentUser?.getIdToken();
    socket.emit('radio_update', { retroId, state: newState, token });
    
    if (isPlaying) player.playVideo();
    else player.pauseVideo();
  };

  const handleSetUrl = async () => {
    if (!canManageRadio || !localUrl.trim()) return;
    const newState = {
      url: localUrl,
      isPlaying: false,
      timestamp: 0,
      timeAtUpdate: Date.now()
    };
    setRadioState(newState);
    const token = await firebaseAuth.currentUser?.getIdToken();
    socket.emit('radio_update', { retroId, state: newState, token });
    setShowSettings(false);
  };

  const ytInfo = extractYouTubeId(radioState.url);
  
  const opts = {
    height: '100',
    width: '200',
    playerVars: {
      autoplay: 0,
      controls: 0,
      disablekb: 1,
      fs: 0,
      rel: 0,
      modestbranding: 1,
      origin: window.location.origin,
      ...(ytInfo?.type === 'playlist' ? { listType: 'playlist', list: ytInfo.id } : {})
    },
  };

  return (
    <div 
      className="retro-radio-container"
      style={{
        transform: `translate(${position.x}px, ${position.y}px)`,
        transition: isDragging ? 'none' : 'transform 0.1s ease',
        zIndex: isDragging ? 1100 : 1000
      }}
    >
      {(canManageRadio || radioState.url) && (
        <div className={`retro-radio-card glass-panel ${isMinimized ? 'minimized' : ''}`}>
          <div className="radio-header">
            <div 
              className="drag-handle" 
              onMouseDown={handleMouseDown}
              style={{ cursor: isDragging ? 'grabbing' : 'grab', display: 'flex', alignItems: 'center', color: 'var(--text-secondary)', marginRight: '8px' }}
              title="Mover Rádio"
            >
              <GripHorizontal size={18} />
            </div>
            <div className="radio-title" onClick={() => setIsMinimized(!isMinimized)} style={{ cursor: 'pointer', flex: 1 }}>
              <Music size={20} className={radioState.isPlaying ? 'animate-pulse' : ''} />
              <span>Rádio da Squad</span>
            </div>
            <div style={{ display: 'flex', gap: '4px' }}>
              {canManageRadio && !isMinimized && (
                <button 
                  className="radio-btn radio-btn-small" 
                  onClick={() => setShowSettings(!showSettings)}
                  title="Configurar Rádio"
                >
                  <Settings size={16} />
                </button>
              )}
              <button 
                className="radio-btn radio-btn-small" 
                onClick={() => setIsMinimized(!isMinimized)}
                title={isMinimized ? "Expandir" : "Minimizar"}
              >
                {isMinimized ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>
            </div>
          </div>
          
          {!isMinimized && (
            <>

          {showSettings && canManageRadio && (
            <div className="radio-settings">
              <div className="radio-input-group">
                <input
                  type="text"
                  placeholder="URL do Youtube"
                  className="radio-input"
                  value={localUrl}
                  onChange={(e) => setLocalUrl(e.target.value)}
                />
                <button className="btn-primary" onClick={handleSetUrl} style={{ padding: '8px' }}>
                  <Check size={16} />
                </button>
              </div>
            </div>
          )}

          {radioState.url && canManageRadio && playerReady && (
            <div className="radio-controls">
              {radioState.isPlaying ? (
                <button className="radio-btn" onClick={() => handleUpdateRadio(false)}>
                  <Pause size={24} fill="currentColor" />
                </button>
              ) : (
                <button className="radio-btn" onClick={() => handleUpdateRadio(true)}>
                  <Play size={24} fill="currentColor" style={{ marginLeft: '4px' }} />
                </button>
              )}
            </div>
          )}
          
          {radioState.url && playerReady && (
            <div className="radio-volume-control" style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '12px', padding: '0 12px 12px 12px' }}>
              <button 
                onClick={() => updateSoundEnabled(!soundEnabled)} 
                style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                title={soundEnabled ? 'Desativar Som' : 'Ativar Som'}
              >
                {soundEnabled && volume > 0 ? <Volume2 size={16} /> : <VolumeX size={16} />}
              </button>
              <input 
                type="range" 
                min="0" 
                max="100" 
                value={volume}
                onChange={(e) => updateVolume(Number(e.target.value))}
                disabled={!soundEnabled}
                style={{ flex: 1, cursor: soundEnabled ? 'pointer' : 'not-allowed' }}
              />
            </div>
          )}
          
          {radioState.url && radioState.isPlaying && !isPlayingLocally && (
            <div style={{ textAlign: 'center', marginTop: '8px' }}>
              <button 
                className="btn-primary" 
                style={{ padding: '6px 12px', fontSize: '0.8rem', borderRadius: '20px', animation: 'pulse 2s infinite' }}
                onClick={handleManualSync}
              >
                🎵 Ligar Som (Sincronizar)
              </button>
            </div>
          )}
          
          {radioState.url && !canManageRadio && (
            <div style={{ textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.9rem', marginTop: '8px' }}>
              {radioState.isPlaying ? (
                isPlayingLocally ? 'Música tocando...' : ''
              ) : 'Rádio pausada'}
            </div>
          )}
            </>
          )}
        </div>
      )}

      {/* Hidden YouTube Player */}
      {ytInfo && (
        <div className="youtube-player-hidden">
          <YouTube 
            videoId={ytInfo.type === 'video' ? ytInfo.id : undefined}
            opts={opts}
            onReady={handleReady}
            onStateChange={(e) => {
              if (e.data === YouTube.PlayerState.PLAYING) {
                setIsPlayingLocally(true);
              } else if (e.data === YouTube.PlayerState.PAUSED || e.data === YouTube.PlayerState.ENDED) {
                setIsPlayingLocally(false);
              }
              // Automatically sync pausing if it happens outside React controls
              if (canManageRadio && e.data === YouTube.PlayerState.PAUSED && radioState.isPlaying) {
                 handleUpdateRadio(false);
              }
            }}
          />
        </div>
      )}
    </div>
  );
};

export default RetroRadio;
