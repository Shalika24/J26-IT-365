package com.naada.apigateway.controller;

import com.google.api.client.googleapis.auth.oauth2.GoogleIdToken;
import com.google.api.client.googleapis.auth.oauth2.GoogleIdTokenVerifier;
import com.google.api.client.http.javanet.NetHttpTransport;
import com.google.api.client.json.gson.GsonFactory;
import com.naada.apigateway.dto.GoogleLoginRequest;
import com.naada.apigateway.entity.User;
import com.naada.apigateway.repository.UserRepository;
import com.naada.apigateway.security.JwtTokenProvider;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.Collections;
import java.util.Map;
import java.util.Optional;

@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private final UserRepository userRepository;
    private final JwtTokenProvider tokenProvider;
    private final GoogleIdTokenVerifier verifier;

    @Value("${jwt.cookieName}")
    private String cookieName;

    @Value("${jwt.expirationMs}")
    private int jwtExpirationMs;

    public AuthController(UserRepository userRepository,
                          JwtTokenProvider tokenProvider,
                          @Value("${google.client.id}") String clientId) {
        this.userRepository = userRepository;
        this.tokenProvider = tokenProvider;
        this.verifier = new GoogleIdTokenVerifier.Builder(new NetHttpTransport(), new GsonFactory())
                .setAudience(Collections.singletonList(clientId))
                .build();
    }

    @PostMapping("/google")
    public ResponseEntity<?> authenticateUser(@Valid @RequestBody GoogleLoginRequest loginRequest, HttpServletResponse response) {
        try {
            GoogleIdToken idToken = verifier.verify(loginRequest.getIdToken());
            if (idToken != null) {
                GoogleIdToken.Payload payload = idToken.getPayload();

                String googleSub = payload.getSubject();
                String email = payload.getEmail();
                String name = (String) payload.get("name");
                String pictureUrl = (String) payload.get("picture");

                // Upsert User
                Optional<User> existingUser = userRepository.findByGoogleSub(googleSub);
                User user;
                if (existingUser.isPresent()) {
                    user = existingUser.get();
                    // Update profile fields
                    user.setName(name);
                    user.setAvatarUrl(pictureUrl);
                    user = userRepository.save(user);
                } else {
                    user = new User();
                    user.setGoogleSub(googleSub);
                    user.setEmail(email);
                    user.setName(name);
                    user.setAvatarUrl(pictureUrl);
                    user = userRepository.save(user);
                }

                String jwt = tokenProvider.generateToken(user.getId(), user.getEmail());

                Cookie cookie = new Cookie(cookieName, jwt);
                cookie.setHttpOnly(true);
                cookie.setPath("/");
                cookie.setMaxAge(jwtExpirationMs / 1000);
                response.addCookie(cookie);

                return ResponseEntity.ok(Map.of("message", "Authenticated successfully", "user", user));
            } else {
                return ResponseEntity.status(401).body("Invalid ID token.");
            }
        } catch (Exception e) {
            return ResponseEntity.status(500).body("Error verifying token: " + e.getMessage());
        }
    }

    @GetMapping("/me")
    public ResponseEntity<?> getCurrentUser(Authentication authentication) {
        if (authentication == null || !authentication.isAuthenticated()) {
            return ResponseEntity.status(401).body("Not authenticated");
        }
        Long userId = (Long) authentication.getPrincipal();
        Optional<User> user = userRepository.findById(userId);
        if (user.isPresent()) {
            return ResponseEntity.ok(user.get());
        }
        return ResponseEntity.status(404).body("User not found");
    }

    @PostMapping("/logout")
    public ResponseEntity<?> logout(HttpServletResponse response) {
        Cookie cookie = new Cookie(cookieName, null);
        cookie.setHttpOnly(true);
        cookie.setPath("/");
        cookie.setMaxAge(0);
        response.addCookie(cookie);
        return ResponseEntity.ok(Map.of("message", "Logged out successfully"));
    }
}
