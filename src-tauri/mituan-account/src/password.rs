use std::time::{Duration, Instant};

use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use base64::{Engine, prelude::BASE64_STANDARD};
use reqwest::{Method, header::HeaderMap};
use rsa::sha2::{Digest, Sha256};
use rsa::{
    Oaep, RsaPublicKey,
    pkcs8::{DecodePublicKey, EncodePublicKey},
    rand_core::{OsRng, RngCore},
    traits::PublicKeyParts,
};
use serde_json::{Value, json};

use crate::{
    ApiError, Client, Result,
    transport::{incompatible, text},
};

const KEY_ENDPOINT: &str = "/api/user/login/encryption-key";
// 来自固定 New API 前端 password-encryption.ts 的 KEY_CACHE_TTL_MS。
const KEY_TTL: Duration = Duration::from_secs(300);

pub(crate) struct CachedKey {
    key: RsaPublicKey,
    kid: String,
    at: Instant,
}

impl Client {
    pub(crate) async fn encrypted_password(&self, password: &str) -> Result<Value> {
        let mut cached = self.encryption_key.lock().await;
        if cached
            .as_ref()
            .is_some_and(|key| key.at.elapsed() >= KEY_TTL)
        {
            *cached = None;
        }
        if cached.is_none() {
            let response = self
                .send(Method::GET, KEY_ENDPOINT, HeaderMap::new(), None)
                .await?;
            let data = response.data(KEY_ENDPOINT)?;
            let kid = text(data, "kid", KEY_ENDPOINT)?;
            let pem = text(data, "public_key", KEY_ENDPOINT)?;
            let key = RsaPublicKey::from_public_key_pem(pem)
                .map_err(|_| incompatible(KEY_ENDPOINT, "public_key"))?;
            // AI 设置的资源保护边界，rc.47 使用 RSA-2048；升级超出边界时显式报不兼容。
            if !(2048..=8192).contains(&key.n().bits()) {
                return Err(incompatible(KEY_ENDPOINT, "public_key 位数"));
            }
            let der = key
                .to_public_key_der()
                .map_err(|_| incompatible(KEY_ENDPOINT, "public_key"))?;
            let expected = format!("{:x}", Sha256::digest(der.as_bytes()));
            if kid != &expected[..32] {
                return Err(incompatible(KEY_ENDPOINT, "kid"));
            }
            *cached = Some(CachedKey {
                key,
                kid: kid.into(),
                at: Instant::now(),
            });
        }
        let key = cached.as_ref().expect("key populated");
        let ciphertext = encrypt(password.as_bytes(), &key.key, &key.kid)?;
        Ok(json!({"password_encrypted": ciphertext, "encryption_key_id": key.kid}))
    }
}

pub(crate) fn encrypt(plaintext: &[u8], key: &RsaPublicKey, kid: &str) -> Result<String> {
    let fail = || ApiError::Rejected("无法加密登录密码，请重新登录".into());
    let mut rng = OsRng;
    if plaintext.len() <= key.size().saturating_sub(66) {
        let cipher = key
            .encrypt(&mut rng, Oaep::new::<Sha256>(), plaintext)
            .map_err(|_| fail())?;
        return Ok(BASE64_STANDARD.encode(cipher));
    }
    let mut secret = [0_u8; 32];
    let mut nonce = [0_u8; 12];
    rng.try_fill_bytes(&mut secret).map_err(|_| fail())?;
    rng.try_fill_bytes(&mut nonce).map_err(|_| fail())?;
    let wrapped = key
        .encrypt(
            &mut rng,
            Oaep::new_with_label::<Sha256, _>("password-v2"),
            &secret,
        )
        .map_err(|_| fail())?;
    let cipher = Aes256Gcm::new_from_slice(&secret).map_err(|_| fail())?;
    let encrypted = cipher
        .encrypt(
            &Nonce::from(nonce),
            Payload {
                msg: plaintext,
                aad: format!("password-v2:{kid}").as_bytes(),
            },
        )
        .map_err(|_| fail())?;
    Ok(format!(
        "v2.{}.{}.{}",
        BASE64_STANDARD.encode(wrapped),
        BASE64_STANDARD.encode(nonce),
        BASE64_STANDARD.encode(encrypted)
    ))
}
