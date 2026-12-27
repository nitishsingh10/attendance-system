import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Switch,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Colors } from '@/theme/colors';
import { mobileFetch } from '@/services/api';
import { useMobileAuth } from '@/context/MobileAuthContext';

interface BatchOption {
  id: string;
  code: string;
  name: string;
  program: string;
}

export default function MobileStudentRegisterScreen() {
  const { user, refresh } = useMobileAuth();
  const router = useRouter();

  const [batches, setBatches] = useState<BatchOption[]>([]);
  const [fullName, setFullName] = useState(user?.fullName || '');
  const [rollNumber, setRollNumber] = useState('');
  const [batchId, setBatchId] = useState('');
  const [phone, setPhone] = useState('');
  const [biometricConsent, setBiometricConsent] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    mobileFetch<{ batches: BatchOption[] }>('/api/v1/auth/batches')
      .then((res) => {
        setBatches(res.batches);
        if (res.batches[0]) setBatchId(res.batches[0].id);
      })
      .catch((err) => setError(err.message));
  }, []);

  const submit = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await mobileFetch('/api/v1/auth/student/register', {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          rollNumber,
          batchId,
          phone: phone || null,
          biometricConsentGiven: biometricConsent,
          alternativeVerificationMode: !biometricConsent,
        }),
      });
      await refresh();
      router.replace('/(tabs)/home');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.title}>Verify Student Profile</Text>
        <Text style={styles.subtitle}>Account: {user?.email}</Text>

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        <Text style={styles.label}>Full Name</Text>
        <TextInput style={styles.input} value={fullName} onChangeText={setFullName} />

        <Text style={styles.label}>Roll Number</Text>
        <TextInput
          style={styles.input}
          value={rollNumber}
          onChangeText={setRollNumber}
          autoCapitalize="characters"
          placeholder="PWIOI25CS042"
        />

        <Text style={styles.label}>Phone Number (optional)</Text>
        <TextInput
          style={styles.input}
          value={phone}
          onChangeText={setPhone}
          keyboardType="phone-pad"
          placeholder="+91..."
        />

        <Text style={styles.label}>Select Batch</Text>
        <View style={styles.batchList}>
          {batches.map((b) => (
            <TouchableOpacity
              key={b.id}
              onPress={() => setBatchId(b.id)}
              style={[styles.batchItem, batchId === b.id && styles.batchSelected]}
            >
              <Text style={[styles.batchCode, batchId === b.id && { color: '#FFFFFF' }]}>
                {b.code} — {b.name}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <View style={styles.consentCard}>
          <View style={styles.consentRow}>
            <Text style={styles.consentTitle}>Consent to Facial Verification</Text>
            <Switch value={biometricConsent} onValueChange={setBiometricConsent} />
          </View>
          <Text style={styles.consentDesc}>
            Encrypted facial embeddings are used solely for classroom attendance. Disabling this
            switches your account to alternative manual faculty verification.
          </Text>
        </View>

        <TouchableOpacity
          style={[styles.submitBtn, (submitting || !batchId) && { opacity: 0.5 }]}
          disabled={submitting || !batchId}
          onPress={submit}
        >
          <Text style={styles.submitText}>
            {submitting ? 'Saving...' : 'Verify & Continue'}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  scroll: { padding: 20 },
  title: { fontSize: 22, fontWeight: '700', color: Colors.textPrimary },
  subtitle: { marginTop: 4, fontSize: 13, color: Colors.textSecondary, marginBottom: 20 },
  errorBox: { backgroundColor: Colors.redBg, borderRadius: 10, padding: 12, marginBottom: 14 },
  errorText: { color: Colors.redText, fontSize: 13 },
  label: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary, marginTop: 12, marginBottom: 6 },
  input: {
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
  },
  batchList: { gap: 8 },
  batchItem: {
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 12,
    padding: 12,
  },
  batchSelected: { backgroundColor: Colors.heroNavy, borderColor: Colors.heroNavy },
  batchCode: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
  consentCard: {
    marginTop: 18,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 14,
    padding: 14,
  },
  consentRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  consentTitle: { fontSize: 14, fontWeight: '600', color: Colors.textPrimary },
  consentDesc: { marginTop: 6, fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },
  submitBtn: {
    marginTop: 22,
    backgroundColor: Colors.primaryBlue,
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: 'center',
  },
  submitText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
});
