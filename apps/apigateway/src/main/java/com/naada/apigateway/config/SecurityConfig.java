package com.naada.apigateway.config;

import com.naada.apigateway.security.JwtAuthFilter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.util.matcher.AntPathRequestMatcher;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

import java.util.List;

@Configuration
@EnableWebSecurity
public class SecurityConfig {

    private final JwtAuthFilter jwtAuthFilter;

    public SecurityConfig(JwtAuthFilter jwtAuthFilter) {
        this.jwtAuthFilter = jwtAuthFilter;
    }

    @Bean
    public SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        http
            .cors(cors -> cors.configurationSource(corsConfigurationSource()))
            .csrf(csrf -> csrf.disable())
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(auth -> auth
                // Public (Google idToken login, logout, etc)
                .requestMatchers(AntPathRequestMatcher.antMatcher("/api/v1/auth/**")).permitAll()

                // IoT Hardware, Streaming & Interactive AI Coach endpoints
                .requestMatchers(
                    AntPathRequestMatcher.antMatcher("/api/v1/iot/pitch-live"),
                    AntPathRequestMatcher.antMatcher("/api/v1/iot/pitch-live/**"),
                    AntPathRequestMatcher.antMatcher("/api/v1/iot/pitch-feedback"),
                    AntPathRequestMatcher.antMatcher("/api/v1/iot/pitch-feedback/**"),
                    AntPathRequestMatcher.antMatcher("/api/v1/iot/session-context"),
                    AntPathRequestMatcher.antMatcher("/api/v1/iot/session-context/**"),
                    AntPathRequestMatcher.antMatcher("/api/v1/iot/stream"),
                    AntPathRequestMatcher.antMatcher("/api/v1/iot/stream/**"),
                    AntPathRequestMatcher.antMatcher("/api/v1/coach/**")
                ).permitAll()

                // Protected endpoints (NAADA JWT)
                .requestMatchers(
                    AntPathRequestMatcher.antMatcher("/api/v1/sessions/**"),
                    AntPathRequestMatcher.antMatcher("/api/v1/profile/**")
                ).authenticated()

                .anyRequest().authenticated()
            );

        http.addFilterBefore(jwtAuthFilter, UsernamePasswordAuthenticationFilter.class);

        return http.build();
    }

    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        CorsConfiguration configuration = new CorsConfiguration();
        // Allow front-end dev & local network origins with credentials
        configuration.setAllowedOriginPatterns(List.of(
            "http://localhost:*",
            "http://127.0.0.1:*",
            "http://192.168.*:*"
        ));
        configuration.setAllowedMethods(List.of("GET", "POST", "PUT", "DELETE", "OPTIONS"));
        configuration.setAllowedHeaders(List.of("Authorization", "Cache-Control", "Content-Type", "X-Device-Key"));
        configuration.setAllowCredentials(true); // Very important for cookies

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", configuration);
        return source;
    }
}
