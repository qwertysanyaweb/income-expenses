package uz.saldo.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "SaldoSession")
public class SecureSessionPlugin extends Plugin {
    private static final String KEY_ALIAS = "saldo.session";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";

    @PluginMethod
    public void read(PluginCall call) {
        JSObject result = new JSObject();
        try {
            String stored = preferences().getString("session", null);
            if (stored != null) {
                String[] parts = stored.split(":", 2);
                Cipher cipher = Cipher.getInstance(TRANSFORMATION);
                cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, decode(parts[0])));
                result.put("value", new String(cipher.doFinal(decode(parts[1])), StandardCharsets.UTF_8));
            }
        } catch (Exception ex) {
            preferences().edit().remove("session").commit();
        }
        call.resolve(result);
    }

    @PluginMethod
    public void write(PluginCall call) {
        String value = call.getString("value");
        if (value == null) {
            call.reject("Missing session");
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, key());
            String stored = encode(cipher.getIV()) + ":" + encode(cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)));
            if (!preferences().edit().putString("session", stored).commit()) {
                call.reject("Could not save session");
                return;
            }
            call.resolve();
        } catch (Exception ex) {
            call.reject("Could not protect session");
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        if (preferences().edit().remove("session").commit()) {
            call.resolve();
        } else {
            call.reject("Could not clear session");
        }
    }

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences("saldo_secure", Context.MODE_PRIVATE);
    }

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.getKey(KEY_ALIAS, null) instanceof SecretKey existing) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build());
        return generator.generateKey();
    }

    private static String encode(byte[] value) {
        return Base64.encodeToString(value, Base64.NO_WRAP);
    }

    private static byte[] decode(String value) {
        return Base64.decode(value, Base64.NO_WRAP);
    }
}
