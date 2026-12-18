import React, { createContext, useContext, useEffect, useState } from 'react';
import { auth, googleProvider } from '../config/firebase';
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  updateProfile
} from 'firebase/auth';
import LoadingScreen from '../components/common/LoadingScreen';

const AuthContext = createContext();

export const useAuth = () => {
  return useContext(AuthContext);
};

const saveLastGoogleUser = (firebaseUser) => {
  if (!firebaseUser) return;
  localStorage.setItem('lastGoogleUser', JSON.stringify({
    name: firebaseUser.displayName,
    email: firebaseUser.email,
    avatar: firebaseUser.photoURL
  }));
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeSquad, setActiveSquad] = useState(null);
  const [authError, setAuthError] = useState(null);

  const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

  const refreshUser = async () => {
    const firebaseUser = auth.currentUser;
    if (!firebaseUser) return;
    try {
      const response = await fetch(`${API_URL}/auth/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firebaseUid: firebaseUser.uid,
          email: firebaseUser.email,
          name: firebaseUser.displayName,
          avatar: firebaseUser.photoURL
        })
      });
      
      if (response.ok) {
        const dbUser = await response.json();
        const validSquads = (dbUser.squads || []).filter(s => s?.squad?._id);

        const mappedUser = {
          id: firebaseUser.uid,
          dbId: dbUser._id,
          name: dbUser.name,
          email: dbUser.email,
          avatar: dbUser.avatar,
          role: dbUser.globalRole,
          status: dbUser.status,
          squads: validSquads
        };
        
        setUser(mappedUser);
        setAuthError(null);

        if (validSquads.length > 0) {
          const savedSquadId = localStorage.getItem('activeSquadId');
          const foundSquad = validSquads.find(s => s.squad?._id === savedSquadId);
          if (foundSquad) {
            setActiveSquad(foundSquad.squad);
          } else {
            setActiveSquad(validSquads[0].squad);
            localStorage.setItem('activeSquadId', validSquads[0].squad._id);
          }
        }
      } else {
        const err = await response.json().catch(() => ({}));
        setAuthError(err.message || 'Não foi possível sincronizar sua conta com o servidor. Tente novamente em instantes.');
      }
    } catch (error) {
      console.error("Erro ao sincronizar usuário com backend:", error);
      setAuthError('Não foi possível conectar ao servidor para concluir o login. Verifique se o backend está disponível e tente novamente em instantes.');
    }
  };

  useEffect(() => {
    getRedirectResult(auth)
      .then((result) => {
        if (result?.user) {
          saveLastGoogleUser(result.user);
        }
      })
      .catch((error) => {
        console.error("Erro no retorno do login com Google:", error);
        if (error?.code === 'auth/unauthorized-domain') {
          setAuthError('Domínio não autorizado no Firebase Auth para login com Google.');
        } else {
          setAuthError('Não foi possível concluir o login com o Google. Verifique se cookies/pop-ups estão permitidos para este site.');
        }
      });

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (firebaseUser) {
        saveLastGoogleUser(firebaseUser);
        setAuthError(null);
        await refreshUser();
        localStorage.removeItem('guestUser');
      } else {
        const savedGuest = localStorage.getItem('guestUser');
        if (savedGuest) {
          setUser(JSON.parse(savedGuest));
        } else {
          setUser(null);
        }
      }
      setLoading(false);
    });

    return unsubscribe;
  }, []);

  const loginWithGoogle = async (forcePrompt = false, emailHint = null) => {
    setAuthError(null);

    if (forcePrompt) {
      googleProvider.setCustomParameters({ prompt: 'select_account' });
    } else if (emailHint) {
      googleProvider.setCustomParameters({ login_hint: emailHint });
    } else {
      googleProvider.setCustomParameters({});
    }

    try {
      const result = await signInWithPopup(auth, googleProvider);
      if (result?.user) {
        saveLastGoogleUser(result.user);
        if (!user) {
          await refreshUser();
        }
      }
    } catch (error) {
      console.error("Erro no login com Google:", error);

      if (
        error?.code === 'auth/popup-blocked' ||
        error?.code === 'auth/operation-not-supported-in-this-environment'
      ) {
        console.warn("Popup bloqueado pelo navegador; redirecionando para login do Google...");
        try {
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch (redirectError) {
          console.error("Erro no login via redirect com Google:", redirectError);
          setAuthError('O navegador bloqueou a janela de login do Google. Permita pop-ups para este site e tente novamente.');
          return;
        }
      }

      if (
        error?.code === 'auth/popup-closed-by-user' ||
        error?.code === 'auth/cancelled-popup-request'
      ) {
        return;
      }

      if (error?.code === 'auth/unauthorized-domain') {
        setAuthError('Domínio não autorizado no Firebase Auth para login com Google.');
      } else {
        setAuthError('Erro ao fazer login com o Google. Tente novamente.');
      }
    }
  };

  const loginAsGuest = (name) => {
    const guestUser = {
      id: `guest-${Date.now()}`,
      name: name,
      email: null,
      avatar: `https://api.dicebear.com/7.x/bottts/svg?seed=${name}`,
      role: 'guest'
    };
    setUser(guestUser);
    localStorage.setItem('guestUser', JSON.stringify(guestUser));
  };

  const updateUserName = async (newName) => {
    if (user?.role === 'guest') {
      const updatedGuest = { ...user, name: newName };
      setUser(updatedGuest);
      localStorage.setItem('guestUser', JSON.stringify(updatedGuest));
    } else if (auth.currentUser) {
      await updateProfile(auth.currentUser, { displayName: newName });
      setUser({ ...user, name: newName });
    }
  };

  const logout = async () => {
    try {
      if (user?.role === 'guest') {
        setUser(null);
        localStorage.removeItem('guestUser');
      } else {
        await signOut(auth);
      }
      setActiveSquad(null);
      localStorage.removeItem('activeSquadId');
    } catch (error) {
      console.error("Erro ao fazer logout:", error);
    }
  };

  const isGlobalAdmin = user?.role === 'admin';
  const manageableSquads = user?.status === 'approved'
    ? (user?.squads || []).filter(s => s?.squad?._id && ['po', 'admin'].includes(s.role))
    : [];
  const manageableSquadIds = manageableSquads.map(s => s.squad._id);
  const canAccessAdmin = Boolean(isGlobalAdmin || manageableSquadIds.length > 0);
  const canManageActiveSquad = Boolean(
    isGlobalAdmin || (activeSquad?._id && manageableSquadIds.includes(activeSquad._id))
  );

  const value = {
    user,
    loading,
    activeSquad,
    authError,
    clearAuthError: () => setAuthError(null),
    isGlobalAdmin,
    manageableSquads,
    manageableSquadIds,
    canAccessAdmin,
    canManageActiveSquad,
    setActiveSquad: (squad) => {
      setActiveSquad(squad);
      if (squad) localStorage.setItem('activeSquadId', squad._id);
      else localStorage.removeItem('activeSquadId');
    },
    loginWithGoogle,
    loginAsGuest,
    logout,
    updateUserName,
    refreshUser
  };

  return (
    <AuthContext.Provider value={value}>
      {loading ? <LoadingScreen /> : children}
    </AuthContext.Provider>
  );
};
